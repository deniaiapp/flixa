import assert from "node:assert/strict";
import { after, before, beforeEach, describe, mock, test } from "node:test";
import type { Pool } from "pg";
import type { AgentAuthContext } from "../middleware/validateAgentAuth";
import { Hono } from "hono";

// Swap getDeniPool and validateAgentAuth for mocks before any module that
// imports them is loaded.
const database = await import("../utils/deni/db");
const getDeniPool = mock.fn(database.getDeniPool);
mock.module("../utils/deni/db", { exports: { ...database, getDeniPool } });
const authMiddleware = await import("../middleware/validateAgentAuth");
const validateAgentAuth = mock.fn(authMiddleware.validateAgentAuth);
mock.module("../middleware/validateAgentAuth", {
  exports: { ...authMiddleware, validateAgentAuth },
});
const { reserveUsageQuota, settleUsageQuota } = await import("../utils/deni/usage");
const { UsageEstimate } = await import("../utils/agent/usageEstimation");
const { finalizeUsage, releaseReservedUsage } = await import("../utils/agent/usageAccounting");
const { createFlixaTestDb } = await import("./helpers/flixa-db");

// Executes production SQL in isolated PostgreSQL/WASM. No external DB or keys.
const { pglite: db } = await createFlixaTestDb();
let app: Hono;
let activeAuth: AgentAuthContext;
const oldAsync = process.env.FLIXA_USAGE_FINALIZE_ASYNC;
const oldDeniKey = process.env.DENI_AI_API_KEY;

before(
  async () => {
    await db.exec(`CREATE TABLE usage_quota (
    user_id TEXT NOT NULL, category TEXT NOT NULL, plan_tier TEXT NOT NULL,
    limit_amount BIGINT, unit TEXT NOT NULL, used BIGINT NOT NULL,
    period_start TIMESTAMPTZ NOT NULL, period_end TIMESTAMPTZ,
    PRIMARY KEY (user_id, category)
  )`);
    // Mirrors deni-ai/src/db/schema/product-usage.ts.
    await db.exec(`CREATE TABLE product_usage (
    id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
    user_id TEXT NOT NULL, product TEXT NOT NULL, metric TEXT NOT NULL, unit TEXT NOT NULL,
    period_start TIMESTAMPTZ NOT NULL, used BIGINT NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
    await db.exec(
      "CREATE UNIQUE INDEX product_usage_user_period_idx ON product_usage (user_id, product, metric, unit, period_start)",
    );
    await db.exec("CREATE TABLE signup_risk (user_id TEXT PRIMARY KEY)");
    await db.exec(`INSERT INTO "user" (id) VALUES ('bootstrap'), ('test-user')`);
    const pool = {
      query: (sql: string, values: unknown[]) => db.query(sql, values),
    } as unknown as Pool;
    getDeniPool.mock.mockImplementation(() => pool);
    await reserveUsageQuota("bootstrap", "premium", "free", false, 1);
    validateAgentAuth.mock.mockImplementation(async (c, next) => {
      activeAuth = await authContext();
      c.set("agentAuth", activeAuth);
      await next();
    });
    const { agentRouter } = await import("../routes/v1/agent");
    app = new Hono().route("/v1", agentRouter);
  },
  { timeout: 30_000 },
);

beforeEach(async () => {
  process.env.FLIXA_USAGE_FINALIZE_ASYNC = "false";
  process.env.DENI_AI_API_KEY = "deni_local_test_key";
  await db.exec("TRUNCATE usage_quota, flixa.usage_reservation, product_usage");
});

after(async () => {
  getDeniPool.mock.restore();
  validateAgentAuth.mock.restore();
  if (oldAsync === undefined) delete process.env.FLIXA_USAGE_FINALIZE_ASYNC;
  else process.env.FLIXA_USAGE_FINALIZE_ASYNC = oldAsync;
  if (oldDeniKey === undefined) delete process.env.DENI_AI_API_KEY;
  else process.env.DENI_AI_API_KEY = oldDeniKey;
  await db.close();
});

async function used(): Promise<number> {
  const result = await db.query<{ used: number }>(
    "SELECT used FROM usage_quota WHERE user_id = 'test-user' AND category = 'premium'",
  );
  return Number(result.rows[0]?.used ?? 0);
}

async function authContext(): Promise<AgentAuthContext> {
  const model = "openai/gpt-5.6-luna";
  const estimate = new UsageEstimate(
    { messages: [{ role: "user", content: "hello" }], max_tokens: 100 },
    model,
  );
  const result = await reserveUsageQuota(
    "test-user",
    "premium",
    "free",
    false,
    estimate.reservationAmount,
  );
  assert.equal(result.allowed, true);
  return {
    userId: "test-user",
    modelId: model,
    modelCategory: "premium",
    tier: "free",
    usageUnit: "units",
    usageReserved: true,
    usageReservation: result.reservation,
    usageEstimate: estimate,
    hasVerifiedPaymentMethod: false,
    tokenUsageMultiplier: 1,
    usageMeteringEnabled: true,
  };
}

describe("atomic usage reservations", () => {
  // The Free pool is $10 = 20M units, shared with basic usage and Deni Run.
  test("remaining 1 token admits only one of 20 requests", async () => {
    await reserveUsageQuota("test-user", "premium", "free", false, 19_999_999);
    const results = await Promise.all(
      Array.from({ length: 20 }, () => reserveUsageQuota("test-user", "premium", "free", false, 1)),
    );
    assert.equal(results.filter((r) => r.allowed).length, 1);
    assert.equal(await used(), 20_000_000);
  });

  test("concurrent first requests cannot exceed the quota", async () => {
    const results = await Promise.all(
      Array.from({ length: 20 }, () =>
        reserveUsageQuota("test-user", "premium", "free", false, 2_000_000),
      ),
    );
    assert.equal(results.filter((r) => r.allowed).length, 10);
    assert.equal(await used(), 20_000_000);
  });

  test("basic usage and Deni Run spend the same pool", async () => {
    await reserveUsageQuota("test-user", "basic", "free", false, 10_000_000);
    // $2.50 of Deni Run = 5M units.
    await db.exec(`INSERT INTO product_usage (user_id, product, metric, unit, period_start, used)
      VALUES ('test-user', 'run', 'model', 'usd_micros',
        date_trunc('month', NOW() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC', 2500000)`);
    assert.equal(
      (await reserveUsageQuota("test-user", "premium", "free", false, 5_000_001)).allowed,
      false,
    );
    assert.equal(
      (await reserveUsageQuota("test-user", "premium", "free", false, 5_000_000)).allowed,
      true,
    );
  });

  test("settles differences exactly once, including duplicate concurrent retries", async () => {
    const { reservation } = await reserveUsageQuota("test-user", "premium", "free", false, 100);
    await Promise.all([settleUsageQuota(reservation!, 30), settleUsageQuota(reservation!, 30)]);
    assert.equal(await used(), 30);
    const second = await reserveUsageQuota("test-user", "premium", "free", false, 100);
    await settleUsageQuota(second.reservation!, 200);
    assert.equal(await used(), 230);
    // Flixa's share of the shared quota is recorded once per settled receipt.
    const ledger = await db.query<{ product: string; metric: string; unit: string; used: number }>(
      "SELECT product, metric, unit, used FROM product_usage WHERE user_id = 'test-user'",
    );
    assert.deepEqual(
      ledger.rows.map((row) => ({ ...row, used: Number(row.used) })),
      [{ product: "flixa", metric: "premium", unit: "units", used: 230 }],
    );
  });

  test("pre-response errors refund reservations", async () => {
    const auth = await authContext();
    await releaseReservedUsage(auth);
    await releaseReservedUsage(auth);
    assert.equal(await used(), 0);
  });

  test("old receipts cannot subtract from a new month", async () => {
    const old = await reserveUsageQuota("test-user", "premium", "free", false, 100);
    await db.exec("UPDATE usage_quota SET period_end = '2000-01-01'");
    await reserveUsageQuota("test-user", "premium", "free", false, 80);
    await settleUsageQuota(old.reservation!, 0);
    assert.equal(await used(), 80);
  });

  test("old receipts cannot subtract from a new tier", async () => {
    const old = await reserveUsageQuota("test-user", "premium", "free", false, 100);
    await reserveUsageQuota("test-user", "premium", "plus", false, 80);
    await settleUsageQuota(old.reservation!, 0);
    assert.equal(await used(), 80);
  });

  test("a paid plan's pool follows its billing cycle", async () => {
    // The billing period ends in ten days; a renewal or upgrade moves it a month on.
    const cycleEnd = new Date(Date.now() + 10 * 24 * 60 * 60_000);
    // A day every month has, so the month step below needs no clamping.
    cycleEnd.setUTCDate(Math.min(cycleEnd.getUTCDate(), 28));
    cycleEnd.setUTCMilliseconds(0);
    const first = await reserveUsageQuota("test-user", "premium", "plus", false, 100, {
      usageCycleEnd: cycleEnd,
    });
    const row = await db.query<{ period_end: Date }>(
      "SELECT period_end FROM usage_quota WHERE user_id = 'test-user' AND category = 'premium'",
    );
    assert.equal(new Date(row.rows[0]!.period_end).getTime(), cycleEnd.getTime());

    // The same cycle keeps the usage; its ledger rows are keyed one month before its end.
    await reserveUsageQuota("test-user", "premium", "plus", false, 50, { usageCycleEnd: cycleEnd });
    assert.equal(await used(), 150);
    await settleUsageQuota(first.reservation!, 100);
    const ledger = await db.query<{ period_start: Date }>(
      "SELECT period_start FROM product_usage WHERE user_id = 'test-user'",
    );
    const key = new Date(cycleEnd);
    key.setUTCMonth(key.getUTCMonth() - 1);
    assert.equal(new Date(ledger.rows[0]!.period_start).getTime(), key.getTime());

    // An upgrade restarts the billing cycle: a new pool.
    const nextCycleEnd = new Date(cycleEnd.getTime() + 20 * 24 * 60 * 60_000);
    await reserveUsageQuota("test-user", "premium", "plus", false, 80, {
      usageCycleEnd: nextCycleEnd,
    });
    assert.equal(await used(), 80);
  });

  test("Deni Run spend of another usage period does not count against the pool", async () => {
    const cycleEnd = new Date(Date.now() + 10 * 24 * 60 * 60_000);
    // $10 of Deni Run in the calendar month, the whole Free pool; the plan started since.
    await db.exec(`INSERT INTO product_usage (user_id, product, metric, unit, period_start, used)
      VALUES ('test-user', 'run', 'model', 'usd_micros',
        date_trunc('month', NOW() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC', 10000000)`);
    assert.equal(
      (await reserveUsageQuota("test-user", "premium", "free", false, 1)).allowed,
      false,
    );
    assert.equal(
      (
        await reserveUsageQuota("test-user", "premium", "plus", false, 1, {
          usageCycleEnd: cycleEnd,
        })
      ).allowed,
      true,
    );
  });

  test("a cached billing profile does not reset a row written with newer billing data", async () => {
    const staleCycleEnd = new Date(Date.now() + 10 * 24 * 60 * 60_000);
    const cycleEnd = new Date(Date.now() + 30 * 24 * 60 * 60_000);
    const fetchedAt = new Date(Date.now() - 30_000);
    // The web app already started the new period after this profile was cached.
    await reserveUsageQuota("test-user", "premium", "plus", false, 100, {
      usageCycleEnd: cycleEnd,
    });
    await reserveUsageQuota("test-user", "premium", "plus", false, 40, {
      usageCycleEnd: staleCycleEnd,
      fetchedAt,
    });
    assert.equal(await used(), 140);
  });

  test("a legacy-unit quota row is reset and stored in units", async () => {
    await db.exec(`INSERT INTO usage_quota
      (user_id, category, plan_tier, limit_amount, unit, used, period_start, period_end)
      VALUES ('test-user', 'premium', 'free', 20000000, 'tokens', 19999999, NOW(), NOW() + INTERVAL '1 day')`);
    const result = await reserveUsageQuota("test-user", "premium", "free", false, 80);
    assert.equal(result.allowed, true);
    assert.equal(result.unit, "units");
    assert.equal(await used(), 80);
    const row = await db.query<{ unit: string }>(
      "SELECT unit FROM usage_quota WHERE user_id = 'test-user' AND category = 'premium'",
    );
    assert.equal(row.rows[0]?.unit, "units");
  });

  test("receipt creation failure rolls back the quota debit", async () => {
    await reserveUsageQuota("test-user", "premium", "free", false, 100);
    await db.exec(
      "ALTER TABLE flixa.usage_reservation ADD CONSTRAINT test_fail CHECK (amount < 150)",
    );
    try {
      await assert.rejects(reserveUsageQuota("test-user", "premium", "free", false, 200));
      assert.equal(await used(), 100);
    } finally {
      await db.exec("ALTER TABLE flixa.usage_reservation DROP CONSTRAINT test_fail");
    }
  });
});

describe("stream accounting", () => {
  test("only forwarded output limits can reduce the reservation", () => {
    const model = "openai/gpt-5.6-luna";
    const body = { max_tokens: 1000, max_output_tokens: 1, max_completion_tokens: 1 };
    assert.equal(
      new UsageEstimate(body, model, "chat").reservationAmount,
      new UsageEstimate({ max_tokens: 1000 }, model).reservationAmount,
    );
    assert.equal(
      new UsageEstimate(body, model, "messages").reservationAmount,
      new UsageEstimate({ max_tokens: 1000 }, model).reservationAmount,
    );
    assert.ok(
      new UsageEstimate(body, model, "responses").reservationAmount <
        new UsageEstimate(body, model, "chat").reservationAmount,
    );
    assert.ok(
      new UsageEstimate(body, model, "compact").reservationAmount >
        new UsageEstimate(body, model, "chat").reservationAmount,
    );
  });

  test("disconnect before usage arrives charges observed text and input", async () => {
    const auth = await authContext();
    auth.usageEstimate!.observe({ choices: [{ delta: { content: "abcdefgh" } }] });
    await finalizeUsage(auth, {}, false);
    assert.equal(await used(), auth.usageEstimate!.inputTokens + 2 * 5);
    await releaseReservedUsage(auth);
    assert.equal(await used(), auth.usageEstimate!.inputTokens + 2 * 5);
  });

  test("Anthropic interruption preserves cache reads and estimates partial output", async () => {
    const auth = await authContext();
    auth.usageEstimate!.observe({ type: "content_block_delta", delta: { text: "a".repeat(80) } });
    await finalizeUsage(
      auth,
      { input_tokens: 10, cache_read_input_tokens: 1000, output_tokens: 1 },
      false,
    );
    assert.equal(await used(), 210);
  });

  test("actual completion usage wins over fallback estimates", async () => {
    const auth = await authContext();
    auth.usageEstimate!.observe({ choices: [{ delta: { content: "a".repeat(400) } }] });
    const usage = { prompt_tokens: 10, completion_tokens: 2 };
    auth.usageEstimate!.observe({ choices: [], usage });
    await finalizeUsage(auth, usage, false);
    assert.equal(await used(), 20);
  });

  test("valid zero usage refunds the full hold", async () => {
    const auth = await authContext();
    await finalizeUsage(auth, { input_tokens: 0, output_tokens: 0 });
    assert.equal(await used(), 0);
  });

  test("tracks tool arguments and reasoning without counting protocol bytes", () => {
    const estimate = new UsageEstimate({}, "openai/gpt-5.6-luna");
    estimate.observe({ type: "response.function_call_arguments.delta", delta: "abcd" });
    estimate.observe({ type: "content_block_delta", delta: { thinking: "efgh" } });
    estimate.observe({
      choices: [{ delta: { tool_calls: [{ function: { arguments: "ijkl" } }] } }],
    });
    estimate.observe({ type: "response.created", response: { id: "ignored" } });
    assert.equal(estimate.outputTokens, 3);
  });
});

function mockFetch(implementation: (...args: Parameters<typeof fetch>) => Promise<Response>) {
  return mock.method(globalThis, "fetch", implementation);
}

describe("Responses route streaming", () => {
  async function request() {
    return app.request("/v1/agent/responses", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "openai/gpt-5.6-luna", input: "hello", stream: true }),
    });
  }

  test("client cancellation aborts upstream and charges streamed deltas without usage", async () => {
    let upstreamSignal: AbortSignal | undefined;
    const fetchSpy = mockFetch(async (_url, init) => {
      upstreamSignal = init?.signal as AbortSignal;
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(
              new TextEncoder().encode(
                'data: {"type":"response.output_text.delta","delta":"abcdefgh"}\n\n',
              ),
            );
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      );
    });
    try {
      const response = await request();
      assert.equal(response.status, 200);
      const reader = response.body!.getReader();
      const chunk = await reader.read();
      assert.ok(new TextDecoder().decode(chunk.value).includes("abcdefgh"));
      await reader.cancel();
      assert.equal(upstreamSignal?.aborted, true);
      assert.equal(await used(), activeAuth.usageEstimate!.inputTokens + 10);
    } finally {
      fetchSpy.mock.restore();
    }
  });

  test("upstream stream errors charge already observed deltas instead of refunding", async () => {
    let controller: ReadableStreamDefaultController<Uint8Array>;
    const fetchSpy = mockFetch(
      async () =>
        new Response(
          new ReadableStream({
            start(c) {
              controller = c;
              c.enqueue(
                new TextEncoder().encode(
                  'data: {"type":"response.function_call_arguments.delta","delta":"abcdefgh"}\n\n',
                ),
              );
            },
          }),
        ),
    );
    try {
      const response = await request();
      assert.equal(response.status, 200);
      const reader = response.body!.getReader();
      await reader.read();
      controller!.error(new Error("local simulated upstream disconnect"));
      await assert.rejects(
        reader.read(),
        (error: unknown) =>
          error instanceof Error && error.message.includes("local simulated upstream disconnect"),
      );
      assert.equal(await used(), activeAuth.usageEstimate!.inputTokens + 10);
    } finally {
      fetchSpy.mock.restore();
    }
  });

  test("successful SSE completion settles to authoritative cached-token usage", async () => {
    const events = [
      { type: "response.output_text.delta", delta: "abcdefgh" },
      {
        type: "response.completed",
        response: {
          usage: {
            input_tokens: 100,
            output_tokens: 2,
            input_tokens_details: { cached_tokens: 80 },
          },
        },
      },
    ];
    const fetchSpy = mockFetch(
      async () =>
        new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("")),
    );
    try {
      const response = await request();
      assert.equal(response.status, 200);
      assert.ok((await response.text()).includes("response.completed"));
      assert.equal(await used(), 38);
    } finally {
      fetchSpy.mock.restore();
    }
  });

  test("upstream HTTP rejection refunds the hold", async () => {
    const fetchSpy = mockFetch(async () => new Response("upstream unavailable", { status: 503 }));
    try {
      const response = await request();
      assert.equal(response.status, 503);
      assert.equal(await used(), 0);
    } finally {
      fetchSpy.mock.restore();
    }
  });

  test("sends every model to Deni AI API under its catalog id", async () => {
    let upstreamUrl = "";
    let upstreamInit: RequestInit | undefined;
    const fetchSpy = mockFetch(async (url, init) => {
      upstreamUrl = String(url);
      upstreamInit = init;
      return Response.json({ id: "resp_1", usage: { input_tokens: 1, output_tokens: 1 } });
    });
    try {
      const response = await app.request("/v1/agent/responses", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: "openai/gpt-6.2-sol", input: "hello" }),
      });
      assert.equal(response.status, 200);
      // Deni AI API sends GPT-6.2 Sol on to its gateway itself.
      assert.equal(upstreamUrl, "https://api.deniai.app/v1/responses");
      assert.equal(JSON.parse(String(upstreamInit?.body)).model, "openai/gpt-6.2-sol");
      assert.equal(
        (upstreamInit?.headers as Record<string, string> | undefined)?.Authorization,
        "Bearer deni_local_test_key",
      );
    } finally {
      fetchSpy.mock.restore();
    }
  });
});

describe("every route goes through Deni AI API", () => {
  function capture(reply: () => Response) {
    const sent: Array<{ url: string; headers: Headers; body: Record<string, unknown> }> = [];
    const spy = mockFetch(async (url, init) => {
      sent.push({
        url: String(url instanceof Request ? url.url : url),
        headers: new Headers(url instanceof Request ? url.headers : init?.headers),
        body: JSON.parse(
          String(url instanceof Request ? await url.clone().text() : init?.body),
        ) as Record<string, unknown>,
      });
      return reply();
    });
    return { sent, spy };
  }

  test("Anthropic messages, under the catalog id, with the client's anthropic-* headers", async () => {
    const { sent, spy } = capture(() =>
      Response.json({
        id: "msg_1",
        type: "message",
        role: "assistant",
        content: [{ type: "text", text: "hi" }],
        usage: { input_tokens: 3, output_tokens: 1 },
      }),
    );
    try {
      const response = await app.request("/v1/messages", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "anthropic-beta": "interleaved-thinking-2025-05-14",
        },
        body: JSON.stringify({
          model: "claude-sonnet-5-5",
          max_tokens: 16,
          messages: [{ role: "user", content: "hi" }],
        }),
      });
      assert.equal(response.status, 200);
      assert.equal(sent[0]!.url, "https://api.deniai.app/v1/messages");
      assert.equal(sent[0]!.headers.get("authorization"), "Bearer deni_local_test_key");
      assert.equal(sent[0]!.headers.get("anthropic-beta"), "interleaved-thinking-2025-05-14");
      assert.equal(sent[0]!.body.model, "anthropic/claude-sonnet-5.5");
      // Automatic prompt caching for Claude.
      assert.notEqual(sent[0]!.body.cache_control, undefined);
    } finally {
      spy.mock.restore();
    }
  });

  test("chat completions, with the effort as reasoning_effort", async () => {
    const { sent, spy } = capture(() =>
      Response.json({
        id: "chatcmpl_1",
        object: "chat.completion",
        created: 1,
        model: "m",
        choices: [
          { index: 0, message: { role: "assistant", content: "hi" }, finish_reason: "stop" },
        ],
        usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 },
      }),
    );
    try {
      const response = await app.request("/v1/agent/chat/completions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model: "openai/gpt-6-luna",
          messages: [{ role: "user", content: "hi" }],
          reasoning_effort: "high",
        }),
      });
      assert.equal(response.status, 200);
      assert.equal(sent[0]!.url, "https://api.deniai.app/v1/chat/completions");
      assert.equal(sent[0]!.body.reasoning_effort, "high");
      assert.equal(sent[0]!.body.reasoning, undefined);
      assert.equal(sent[0]!.body.cache_control, undefined);
    } finally {
      spy.mock.restore();
    }
  });

  test("compaction", async () => {
    const { sent, spy } = capture(() =>
      Response.json({ id: "resp_1", object: "response.compaction", output: [], usage: {} }),
    );
    try {
      const response = await app.request("/v1/agent/responses/compact", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: "openai/gpt-6.2-sol", input: "a long history" }),
      });
      assert.equal(response.status, 200);
      assert.equal(sent[0]!.url, "https://api.deniai.app/v1/responses/compact");
      assert.equal(sent[0]!.body.model, "openai/gpt-6.2-sol");
    } finally {
      spy.mock.restore();
    }
  });

  for (const [path, model, body] of [
    [
      "/v1/agent/chat/completions",
      "anthropic/claude-sonnet-5.5",
      { messages: [{ role: "user", content: "hi" }] },
    ],
    [
      "/v1/agent/chat/completions",
      "claude-haiku-5-5",
      { messages: [{ role: "user", content: "hi" }] },
    ],
    ["/v1/agent/responses/compact", "anthropic/claude-opus-5.5", { input: "a long history" }],
  ] as const) {
    test(`Claude is refused on ${path} (${model}): it is served on /v1/messages and Responses`, async () => {
      const { sent, spy } = capture(() => Response.json({}));
      try {
        const response = await app.request(path, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ model, ...body }),
        });
        assert.equal(response.status, 400);
        const payload = (await response.json()) as {
          error: { type: string; code: string; param: string; message: string };
        };
        assert.equal(payload.error.type, "invalid_request_error");
        assert.equal(payload.error.code, "unsupported_endpoint");
        assert.equal(payload.error.param, "model");
        assert.match(payload.error.message, /POST \/v1\/messages/);
        // Refused before anything is reserved or sent upstream.
        assert.equal(sent.length, 0);
        assert.equal(await used(), 0);
      } finally {
        spy.mock.restore();
      }
    });
  }

  for (const headers of [
    { "x-flixa-client": "vscode/1.0.0" },
    { "user-agent": "flixa-cli/0.9.0" },
  ]) {
    test(`an older Flixa client sending Claude to Chat Completions is asked to update (${Object.keys(headers)[0]})`, async () => {
      const { sent, spy } = capture(() => Response.json({}));
      try {
        const response = await app.request("/v1/agent/chat/completions", {
          method: "POST",
          headers: { "content-type": "application/json", ...headers },
          body: JSON.stringify({
            model: "anthropic/claude-sonnet-5.5",
            messages: [{ role: "user", content: "hi" }],
          }),
        });
        // The 403 `client_update_required` older clients already show as an update prompt.
        assert.equal(response.status, 403);
        const payload = (await response.json()) as { error: { code: string; message: string } };
        assert.equal(payload.error.code, "client_update_required");
        assert.match(payload.error.message, /Please update Flixa/);
        assert.equal(sent.length, 0);
        assert.equal(await used(), 0);
      } finally {
        spy.mock.restore();
      }
    });
  }

  const claudeReply = {
    id: "msg_01Abc",
    type: "message",
    role: "assistant",
    content: [
      { type: "thinking", thinking: "Greet.", signature: "sig-1" },
      { type: "text", text: "hi" },
    ],
    stop_reason: "end_turn",
    usage: { input_tokens: 3, cache_read_input_tokens: 40, output_tokens: 2 },
  };

  test("Responses serves Claude through Deni AI API's /v1/messages, as a Messages request", async () => {
    const { sent, spy } = capture(() => Response.json(claudeReply));
    try {
      const response = await app.request("/v1/agent/responses", {
        method: "POST",
        // An older Flixa client: served again, with no update prompt.
        headers: { "content-type": "application/json", "user-agent": "flixa-cli/0.9.0" },
        body: JSON.stringify({
          model: "claude-sonnet-5-5",
          instructions: "You are Flixa.",
          input: "hi",
          reasoning: { effort: "high", context: "all_turns" },
          tools: [{ type: "function", name: "Read", parameters: { type: "object" } }],
          tool_choice: "auto",
          store: false,
          include: ["reasoning.encrypted_content"],
        }),
      });
      assert.equal(response.status, 200);
      assert.equal(sent[0]!.url, "https://api.deniai.app/v1/messages");
      assert.equal(sent[0]!.headers.get("authorization"), "Bearer deni_local_test_key");
      assert.equal(sent[0]!.headers.get("anthropic-beta"), "thinking-binding-controls-2026-08-01");
      const upstream = sent[0]!.body;
      assert.equal(upstream.model, "anthropic/claude-sonnet-5.5");
      assert.equal(upstream.stream, false);
      assert.deepEqual(upstream.system, [{ type: "text", text: "You are Flixa." }]);
      assert.deepEqual(upstream.messages, [
        { role: "user", content: [{ type: "text", text: "hi" }] },
      ]);
      assert.deepEqual(upstream.tools, [{ name: "Read", input_schema: { type: "object" } }]);
      assert.deepEqual(upstream.output_config, { effort: "high" });
      // Automatic prompt caching, as on /v1/messages.
      assert.notEqual(upstream.cache_control, undefined);
      // Responses-only fields do not reach Anthropic.
      for (const field of ["input", "instructions", "reasoning", "store", "include"]) {
        assert.equal(field in upstream, false, field);
      }

      const payload = (await response.json()) as {
        object: string;
        status: string;
        model: string;
        output: Array<{ type: string }>;
        usage: { input_tokens: number; input_tokens_details: { cached_tokens: number } };
      };
      assert.equal(payload.object, "response");
      assert.equal(payload.status, "completed");
      assert.equal(payload.model, "anthropic/claude-sonnet-5.5");
      assert.deepEqual(
        payload.output.map((item) => item.type),
        ["reasoning", "message"],
      );
      assert.equal(payload.usage.input_tokens, 43);
      assert.equal(payload.usage.input_tokens_details.cached_tokens, 40);
      // Metered on Anthropic's own numbers (cached input apart from input), not on the
      // Responses usage returned to the client.
      // 3 input + 40 cached at 0.1 + 2 output at 5.
      assert.equal(await used(), 17);
    } finally {
      spy.mock.restore();
    }
  });

  test("Responses streams Claude as Responses events and meters Anthropic's usage", async () => {
    const frames = [
      { type: "message_start", message: { id: "msg_01Abc", usage: { input_tokens: 3 } } },
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "hi" } },
      { type: "content_block_stop", index: 0 },
      { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 2 } },
      { type: "message_stop" },
    ]
      .map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
      .join("");
    const { sent, spy } = capture(
      () => new Response(frames, { headers: { "content-type": "text/event-stream" } }),
    );
    try {
      const response = await app.request("/v1/agent/responses", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: "anthropic/claude-opus-5.5", input: "hi", stream: true }),
      });
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("content-type"), "text/event-stream");
      assert.equal(sent[0]!.body.stream, true);
      const events = (await response.text())
        .split("\n\n")
        .filter(Boolean)
        .map((frame) => {
          const [event, data] = frame.split("\n");
          const parsed = JSON.parse(data!.slice("data: ".length)) as { type: string };
          assert.equal(event, `event: ${parsed.type}`);
          return parsed;
        });
      assert.deepEqual(
        events.map((event) => event.type),
        [
          "response.created",
          "response.in_progress",
          "response.output_item.added",
          "response.content_part.added",
          "response.output_text.delta",
          "response.output_text.done",
          "response.content_part.done",
          "response.output_item.done",
          "response.completed",
        ],
      );
      const completed = events[events.length - 1] as unknown as {
        response: { output: Array<{ content: Array<{ text: string }> }> };
      };
      assert.equal(completed.response.output[0]!.content[0]!.text, "hi");
      // 3 input + 2 output at 5.
      assert.equal(await used(), 13);
    } finally {
      spy.mock.restore();
    }
  });

  test("Claude's thinking is left out of a Responses request for another model", async () => {
    const { sent, spy } = capture(() =>
      Response.json({ id: "resp_1", usage: { input_tokens: 1, output_tokens: 1 } }),
    );
    try {
      const { encodeClaudeThinking } = await import("../utils/agent/claudeResponsesRequest");
      const response = await app.request("/v1/agent/responses", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model: "openai/gpt-6-luna",
          input: [
            { role: "user", content: "hi" },
            {
              type: "reasoning",
              summary: [],
              encrypted_content: encodeClaudeThinking({
                type: "thinking",
                thinking: "Greet.",
                signature: "sig-1",
              }),
            },
            { type: "reasoning", summary: [], encrypted_content: "gAAAA-openai" },
            { type: "message", role: "assistant", content: "hello" },
          ],
        }),
      });
      assert.equal(response.status, 200);
      assert.deepEqual(
        (sent[0]!.body.input as Array<{ type?: string; encrypted_content?: string }>).map(
          (item) => item.encrypted_content ?? item.type ?? "message",
        ),
        ["message", "gAAAA-openai", "message"],
      );
    } finally {
      spy.mock.restore();
    }
  });

  test("Responses refuses previous_response_id for Claude before anything is reserved", async () => {
    const { sent, spy } = capture(() => Response.json({}));
    try {
      const response = await app.request("/v1/agent/responses", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model: "anthropic/claude-opus-5.5",
          input: "hi",
          previous_response_id: "resp_1",
        }),
      });
      assert.equal(response.status, 400);
      const payload = (await response.json()) as { error: { code: string; param: string } };
      assert.equal(payload.error.code, "unsupported_parameter");
      assert.equal(payload.error.param, "previous_response_id");
      assert.equal(sent.length, 0);
      assert.equal(await used(), 0);
    } finally {
      spy.mock.restore();
    }
  });
});
