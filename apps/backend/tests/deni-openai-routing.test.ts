import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import {
  convertResponsesInputContentToChat,
  getClient,
  toDeniResponsesRequest,
} from "../utils/agent";

const ENV_KEYS = [
  "DENI_AI_API_KEY",
  "DENI_AI_API_BASE_URL",
  "AGENTROUTER_API_KEY",
  "AGENTROUTER_BASE_URL",
] as const;
const previousEnv: Record<string, string | undefined> = {};

before(() => {
  for (const key of ENV_KEYS) previousEnv[key] = process.env[key];
  process.env.DENI_AI_API_KEY = "deni_test_key_0123456789";
  delete process.env.DENI_AI_API_BASE_URL;
  delete process.env.AGENTROUTER_API_KEY;
  delete process.env.AGENTROUTER_BASE_URL;
});

after(() => {
  for (const key of ENV_KEYS) {
    if (previousEnv[key] === undefined) delete process.env[key];
    else process.env[key] = previousEnv[key];
  }
});

describe("getClient", () => {
  test("routes OpenAI models to Deni AI API", () => {
    const result = getClient("openai/gpt-6-luna");
    if ("error" in result) throw new Error(result.error);
    if (result.type !== "deni") throw new Error(`routed to ${result.type}`);

    assert.equal(result.providerName, "deni-ai");
    assert.equal(result.client.baseURL, "https://api.deniai.app/v1");
    assert.equal(result.client.apiKey, "deni_test_key_0123456789");
  });

  test("requires DENI_AI_API_KEY for OpenAI models", () => {
    delete process.env.DENI_AI_API_KEY;
    try {
      assert.deepEqual(getClient("openai/gpt-6-luna"), {
        error: "DENI_AI_API_KEY is required for OpenAI models",
      });
    } finally {
      process.env.DENI_AI_API_KEY = "deni_test_key_0123456789";
    }
  });

  test("routes GPT-6.2 Astra and Sol to AgentRouter when its key is set", () => {
    process.env.AGENTROUTER_API_KEY = "agentrouter-test-key";
    try {
      for (const [model, upstreamModel] of [
        ["openai/gpt-6.2-astra", "gpt-6.2-astra"],
        ["openai/gpt-6.2-sol", "gpt-6.2-sol"],
        ["gpt-6.2-sol", "gpt-6.2-sol"],
      ]) {
        const result = getClient(model);
        if ("error" in result) throw new Error(result.error);
        if (result.type !== "openai") throw new Error(`routed to ${result.type}`);

        assert.equal(result.providerName, "agentrouter");
        assert.equal(result.upstreamModel, upstreamModel);
        assert.equal(result.client.baseURL, "https://agentrouter.org/v1");
        assert.equal(result.client.apiKey, "agentrouter-test-key");
      }

      // Other OpenAI models stay on Deni AI API.
      const luna = getClient("openai/gpt-6-luna");
      assert.equal("error" in luna ? "error" : luna.providerName, "deni-ai");
    } finally {
      delete process.env.AGENTROUTER_API_KEY;
    }
  });

  test("keeps GPT-6.2 Astra and Sol on Deni AI API without the AgentRouter key", () => {
    const result = getClient("openai/gpt-6.2-astra");
    assert.equal("error" in result ? "error" : result.providerName, "deni-ai");
  });

  test("keeps other providers on OpenRouter", () => {
    const previous = process.env.OPENROUTER_API_KEY;
    process.env.OPENROUTER_API_KEY = "local-test-key";
    try {
      const result = getClient("anthropic/claude-sonnet-5.5");
      if ("error" in result) throw new Error(result.error);
      assert.equal(result.type, "openrouter");
    } finally {
      if (previous === undefined) delete process.env.OPENROUTER_API_KEY;
      else process.env.OPENROUTER_API_KEY = previous;
    }
  });
});

test("converts Responses content parts to Chat Completions parts", () => {
  assert.deepEqual(
    convertResponsesInputContentToChat([
      {
        role: "user",
        content: [
          { type: "input_text", text: "look" },
          { type: "input_image", image_url: "data:image/png;base64,AA", detail: "low" },
        ],
      },
      { type: "message", role: "assistant", content: [{ type: "output_text", text: "ok" }] },
      { type: "function_call_output", call_id: "call_1", output: "done" },
    ]),
    [
      {
        role: "user",
        content: [
          { type: "text", text: "look" },
          { type: "image_url", image_url: { url: "data:image/png;base64,AA", detail: "low" } },
        ],
      },
      { type: "message", role: "assistant", content: [{ type: "text", text: "ok" }] },
      { type: "function_call_output", call_id: "call_1", output: "done" },
    ],
  );
});

describe("toDeniResponsesRequest", () => {
  test("keeps only fields Deni reads, in Chat-compatible shapes", () => {
    assert.deepEqual(
      toDeniResponsesRequest({
        model: "openai/gpt-6-luna",
        instructions: "be brief",
        input: [{ role: "user", content: [{ type: "input_text", text: "hi" }] }],
        stream: true,
        reasoning: { effort: "high", context: "all_turns" },
        include: ["reasoning.encrypted_content"],
        store: false,
        prompt_cache_key: "thread-1",
        tools: [{ type: "function", name: "shell", parameters: { type: "object" } }],
        tool_choice: { type: "function", name: "shell" },
      }),
      {
        model: "openai/gpt-6-luna",
        instructions: "be brief",
        input: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
        stream: true,
        max_output_tokens: 128_000,
        tools: [{ type: "function", name: "shell", parameters: { type: "object" } }],
        tool_choice: { type: "function", function: { name: "shell" } },
      },
    );
  });

  test("keeps a client max_output_tokens", () => {
    assert.equal(
      toDeniResponsesRequest({
        model: "openai/gpt-6-luna",
        input: "hi",
        max_output_tokens: 2048,
      }).max_output_tokens,
      2048,
    );
  });

  test("drops tool_choice without tools", () => {
    assert.equal(
      toDeniResponsesRequest({
        model: "openai/gpt-6-luna",
        input: "hi",
        tool_choice: "auto",
      }).tool_choice,
      undefined,
    );
  });
});
