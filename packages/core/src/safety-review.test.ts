import { describe, expect, it } from "vitest";
import { reviewCommandSafety } from "./safety-review";

/** A Responses endpoint that fails for some models and answers `text` for the rest. */
function endpoint(failing: readonly string[], text: string) {
  const asked: string[] = [];
  const fetch = (async (_url: unknown, init?: { body?: unknown }) => {
    const model = String((JSON.parse(String(init?.body)) as { model?: unknown }).model);
    asked.push(model);
    if (failing.includes(model)) {
      return new Response(JSON.stringify({ error: { message: `${model} is unavailable` } }), {
        status: 503,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(
      JSON.stringify({
        output: [{ type: "message", content: [{ type: "output_text", text }] }],
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }) as typeof globalThis.fetch;
  return { asked, client: { apiKey: "k", baseUrl: "http://127.0.0.1:1/v1/agent", fetch } };
}

const SAFE = '{"verdict":"SAFE","reason":"tests"}';

describe("reviewCommandSafety", () => {
  it("asks only the first model when it answers", async () => {
    const { asked, client } = endpoint([], SAFE);
    const review = await reviewCommandSafety({
      client,
      model: "light",
      fallbackModels: ["other"],
      command: "pnpm test",
    });
    expect(review).toEqual({ safe: true, reason: "tests" });
    expect(asked).toEqual(["light"]);
  });

  it("asks the next model when a request fails", async () => {
    const { asked, client } = endpoint(["light"], SAFE);
    const review = await reviewCommandSafety({
      client,
      model: "light",
      fallbackModels: ["other", "light", "last"],
      command: "pnpm test",
    });
    expect(review.safe).toBe(true);
    expect(asked).toEqual(["light", "other"]);
  });

  it("fails closed when no model answers, and does not retry a verdict it cannot read", async () => {
    const down = endpoint(["light", "other"], SAFE);
    const failed = await reviewCommandSafety({
      client: down.client,
      model: "light",
      fallbackModels: ["other"],
      command: "pnpm test",
    });
    expect(failed.safe).toBe(false);
    expect(down.asked).toEqual(["light", "other"]);

    const garbled = endpoint([], "sure, go ahead");
    const unread = await reviewCommandSafety({
      client: garbled.client,
      model: "light",
      fallbackModels: ["other"],
      command: "pnpm test",
    });
    expect(unread.safe).toBe(false);
    expect(garbled.asked).toEqual(["light"]);
  });
});
