import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { Hono } from "hono";
import { accessLog } from "../middleware/accessLog";
import { logErrorResponses } from "../middleware/logErrorResponses";
import { queryHttpErrorLogs } from "../utils/httpErrorLog";

const rawKey = "deni_abcdefghijklmnopqrstuvwxyz012345";

afterEach(() => {
  delete process.env.FLIXA_AUTH_DISABLED;
});

describe("accessLog", () => {
  test("logs a redacted API key fingerprint, not the secret", async () => {
    const lines: string[] = [];
    const originalLog = console.log;
    console.log = (...args: unknown[]) => {
      lines.push(args.map(String).join(" "));
    };

    const app = new Hono();
    app.use("*", accessLog);
    app.get("/v1/ping", (c) => c.json({ ok: true }));

    try {
      const res = await app.request("/v1/ping", {
        headers: { Authorization: `Bearer ${rawKey}` },
      });
      assert.equal(res.status, 200);
    } finally {
      console.log = originalLog;
    }

    const outgoing = lines.find((line) => line.startsWith("--> GET /v1/ping"));
    assert.notEqual(outgoing, undefined);
    assert.ok(outgoing!.includes("key=deni_abc…2345"));
    assert.ok(!outgoing!.includes(rawKey));
  });

  test("omits the API key fingerprint in production", async () => {
    const lines: string[] = [];
    const originalLog = console.log;
    const originalNodeEnv = process.env.NODE_ENV;
    console.log = (...args: unknown[]) => {
      lines.push(args.map(String).join(" "));
    };
    process.env.NODE_ENV = "production";

    const app = new Hono();
    app.use("*", accessLog);
    app.get("/v1/ping", (c) => c.json({ ok: true }));

    try {
      const res = await app.request("/v1/ping", {
        headers: { Authorization: `Bearer ${rawKey}` },
      });
      assert.equal(res.status, 200);
    } finally {
      console.log = originalLog;
      if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = originalNodeEnv;
    }

    const outgoing = lines.find((line) => line.startsWith("--> GET /v1/ping"));
    assert.notEqual(outgoing, undefined);
    assert.ok(!outgoing!.includes("key="));
  });

  test("adds the error type and code to a 5xx status line", async () => {
    const lines: string[] = [];
    const originalLog = console.log;
    console.log = (...args: unknown[]) => {
      lines.push(args.map(String).join(" "));
    };

    const app = new Hono();
    app.use("*", accessLog);
    app.get("/v1/fail", (c) =>
      c.json({ error: { message: "x", type: "server_error", code: "missing_provider_key" } }, 500),
    );
    app.get("/v1/denied", (c) => c.json({ error: { type: "permission_error" } }, 403));

    try {
      assert.equal((await app.request("/v1/fail")).status, 500);
      assert.equal((await app.request("/v1/denied")).status, 403);
    } finally {
      console.log = originalLog;
    }

    const failed = lines.find((line) => line.startsWith("--> GET /v1/fail"));
    assert.ok(failed?.includes("500"));
    assert.ok(failed?.endsWith("type=server_error code=missing_provider_key"));
    const denied = lines.find((line) => line.startsWith("--> GET /v1/denied"));
    assert.ok(denied && !denied.includes("type="));
  });

  test("retains HTTP error metadata without buffering an oversized JSON body", async () => {
    const app = new Hono();
    app.use("*", (c, next) => accessLog(c, next, false));
    const body = { error: { message: "x".repeat(32_768), code: "large_error" } };
    app.get("/v1/oversized-error", (c) => c.json(body, 502));

    const response = await app.request("/v1/oversized-error");
    assert.equal(response.status, 502);
    assert.deepEqual(await response.json(), body);
    const [entry] = queryHttpErrorLogs({ path: "/v1/oversized-error" });
    assert.partialDeepStrictEqual(entry, {
      path: "/v1/oversized-error",
      method: "GET",
      status: 502,
      type: null,
      code: null,
    });
  });
});

describe("logErrorResponses", () => {
  test("includes redacted apiKey on HTTP errors", async () => {
    const payloads: unknown[] = [];
    const originalError = console.error;
    console.error = (...args: unknown[]) => {
      payloads.push(args[1]);
    };

    const app = new Hono();
    app.use("*", logErrorResponses);
    app.get("/v1/fail", (c) => c.json({ error: { message: "nope", code: "invalid_key" } }, 401));

    try {
      const res = await app.request("/v1/fail", {
        headers: { "x-api-key": rawKey },
      });
      assert.equal(res.status, 401);
    } finally {
      console.error = originalError;
    }

    const payload = payloads.find(
      (item): item is Record<string, unknown> => Boolean(item) && typeof item === "object",
    );
    assert.equal(payload?.apiKey, "deni_abc…2345");
    assert.partialDeepStrictEqual(payload?.auth, {
      hasAuthorization: false,
      hasXApiKey: true,
    });
    assert.ok(Array.isArray(payload?.headerNames) && payload.headerNames.includes("x-api-key"));
    assert.ok(!JSON.stringify(payload).includes(rawKey));
  });
});
