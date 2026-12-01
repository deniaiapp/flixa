import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, describe, mock, test } from "node:test";
import { Hono } from "hono";
import type { Context, Next } from "hono";
import type { UsageReservation } from "../utils/deni";

// The route with the user's account behind mocks: who asks, what their plan allows, and
// what is reserved and settled. The search itself is a mocked fetch to Deni AI API.
const authMiddleware = await import("../middleware/validateAgentAuth");
mock.module("../middleware/validateAgentAuth", {
  exports: {
    ...authMiddleware,
    validateAgentApiKey: async (c: Context, next: Next) => {
      c.set("agentUserId", "user-1");
      await next();
    },
  },
});
const deni = await import("../utils/deni");
let allowed = true;
const reserved: number[] = [];
const settled: Array<[string, number]> = [];
mock.module("../utils/deni", {
  exports: {
    ...deni,
    getDeniBillingProfile: async () => ({ tier: "free", hasVerifiedPaymentMethod: false }),
    reserveUsageQuota: async (
      userId: string,
      category: string,
      _tier: string,
      _verified: boolean,
      amount: number,
    ) => {
      reserved.push(amount);
      return allowed
        ? {
            allowed: true,
            remaining: 1,
            reserved: true,
            unit: "units",
            reservation: { id: `r${reserved.length}`, amount, userId, category },
          }
        : { allowed: false, remaining: 0, reserved: false, unit: "units" };
    },
    settleUsageQuota: async (reservation: UsageReservation, amount: number) => {
      settled.push([reservation.id, amount]);
    },
  },
});
const {
  parseWebSearchRequest,
  requestDeniSearch,
  searchReservationUnits,
  searchUsageUnits,
  WebSearchError,
} = await import("../utils/agent/webSearch");
const { searchRouter } = await import("../routes/v1/search");

const app = new Hono().route("/v1", searchRouter);
const search = (body: unknown) =>
  app.request("/v1/agent/search", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

const previous = {
  key: process.env.DENI_AI_API_KEY,
  base: process.env.DENI_AI_API_BASE_URL,
  authDisabled: process.env.FLIXA_AUTH_DISABLED,
};
const restore = (name: string, value: string | undefined) => {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
};
let calls: Array<{ url: string; authorization: string | null; body: unknown }> = [];
let reply: () => Response = () => new Response("unexpected", { status: 500 });

before(() => {
  process.env.DENI_AI_API_KEY = "deni_service_key";
  process.env.DENI_AI_API_BASE_URL = "https://deni.test/v1/";
  delete process.env.FLIXA_AUTH_DISABLED;
  mock.method(globalThis, "fetch", async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({
      url: String(url),
      authorization: new Headers(init?.headers).get("authorization"),
      body: JSON.parse(String(init?.body)),
    });
    return reply();
  });
  mock.method(console, "error", () => undefined);
});

after(() => {
  mock.restoreAll();
  restore("DENI_AI_API_KEY", previous.key);
  restore("DENI_AI_API_BASE_URL", previous.base);
  restore("FLIXA_AUTH_DISABLED", previous.authDisabled);
});

beforeEach(() => {
  allowed = true;
  reserved.length = 0;
  settled.length = 0;
  calls = [];
});

afterEach(() => {
  process.env.DENI_AI_API_KEY = "deni_service_key";
});

const found = () =>
  Response.json({
    object: "search",
    query: "hono",
    results: [
      { title: "Hono", url: "https://hono.dev", published_date: null, text: "A web framework." },
      { title: "No address" },
    ],
    usage: { cost_micros: 9_001, cost_usd: 0.009001 },
  });

describe("web search", () => {
  test("usage follows the cost of a search: $0.50 for a million units", () => {
    assert.equal(searchUsageUnits(9_000), 18_000);
    assert.equal(searchUsageUnits(0.4), 1);
    // Reserved before the search: a request and the text of each result, at list price.
    assert.equal(searchReservationUnits(5), 24_000);
    assert.equal(searchReservationUnits(10), 34_000);
  });

  test("the request is checked before anything is reserved", async () => {
    assert.deepEqual(parseWebSearchRequest({ query: " hono " }), {
      request: { query: "hono", num_results: 5 },
    });
    for (const [body, param] of [
      [null, null],
      [{}, "query"],
      [{ query: "x".repeat(2_001) }, "query"],
      [{ query: "x", num_results: 11 }, "num_results"],
      [{ query: "x", max_characters: 10 }, "max_characters"],
      [{ query: "x", include_domains: "a.com" }, "include_domains"],
      [{ query: "x", include_domains: ["a.com"], exclude_domains: ["b.com"] }, "exclude_domains"],
    ] as const) {
      const response = await search(body);
      const payload = (await response.json()) as { error: { param: string | null } };
      assert.equal(response.status, 400);
      assert.equal(payload.error.param, param);
    }
    assert.deepEqual([reserved, calls], [[], []]);
  });

  test("searches through Deni AI API and charges what the search cost", async () => {
    reply = found;
    const response = await search({ query: "hono", num_results: 2, include_domains: ["hono.dev"] });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      object: "search",
      query: "hono",
      results: [
        { title: "Hono", url: "https://hono.dev", published_date: null, text: "A web framework." },
      ],
      usage: { units: 18_002, unit: "units" },
    });
    assert.deepEqual(calls, [
      {
        url: "https://deni.test/v1/search",
        authorization: "Bearer deni_service_key",
        body: { query: "hono", num_results: 2, include_domains: ["hono.dev"] },
      },
    ]);
    assert.deepEqual(reserved, [18_000]);
    assert.deepEqual(settled, [["r1", 18_002]]);
  });

  test("a search that fails gives the reservation back and says nothing of our account", async () => {
    reply = () =>
      Response.json(
        { error: { code: "INSUFFICIENT_CREDITS", message: "balance $0" } },
        { status: 402 },
      );
    const failed = await search({ query: "hono" });
    assert.equal(failed.status, 502);
    assert.deepEqual(await failed.json(), {
      error: {
        message: "The search failed. Try again in a moment.",
        type: "server_error",
        param: null,
        code: "upstream_error",
      },
    });

    reply = () => Response.json({ error: { code: "upstream_not_configured" } }, { status: 503 });
    const unavailable = await search({ query: "hono" });
    assert.equal(unavailable.status, 503);
    assert.equal(
      ((await unavailable.json()) as { error: { code: string } }).error.code,
      "search_unavailable",
    );

    reply = () => Response.json({ results: [] });
    assert.equal((await search({ query: "hono" })).status, 502);

    assert.deepEqual(settled, [
      ["r1", 0],
      ["r2", 0],
      ["r3", 0],
    ]);
  });

  test("no usage left: nothing is searched", async () => {
    allowed = false;
    const response = await search({ query: "hono" });
    const payload = (await response.json()) as { error: { code: string; canUpgrade: boolean } };
    assert.equal(response.status, 429);
    assert.equal(payload.error.code, "USAGE_LIMIT_EXCEEDED");
    assert.equal(payload.error.canUpgrade, true);
    assert.deepEqual([calls, settled], [[], []]);
  });

  test("without a key for Deni AI API there is no search", async () => {
    delete process.env.DENI_AI_API_KEY;
    await assert.rejects(
      requestDeniSearch({ query: "hono", num_results: 5 }),
      (error: unknown) => error instanceof WebSearchError && error.status === 503,
    );
    assert.equal((await search({ query: "hono" })).status, 503);
    assert.deepEqual([calls, settled], [[], [["r1", 0]]]);
  });
});
