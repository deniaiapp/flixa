import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { getClient, toDeniResponsesRequest } from "../utils/agent";

const ENV_KEYS = ["DENI_AI_API_KEY", "DENI_AI_API_BASE_URL"] as const;
const previousEnv: Record<string, string | undefined> = {};

before(() => {
  for (const key of ENV_KEYS) previousEnv[key] = process.env[key];
  process.env.DENI_AI_API_KEY = "deni_test_key_0123456789";
  delete process.env.DENI_AI_API_BASE_URL;
});

after(() => {
  for (const key of ENV_KEYS) {
    if (previousEnv[key] === undefined) delete process.env[key];
    else process.env[key] = previousEnv[key];
  }
});

describe("getClient", () => {
  test("routes every model to Deni AI API, which routes each on", () => {
    for (const model of [
      "openai/gpt-6-luna",
      "openai/gpt-6.3-astra",
      "openai/gpt-6.2-astra",
      "openai/gpt-6.2-sol",
      "deepseek/deepseek-v4.1-flash",
      "anthropic/claude-opus-5.6",
      "anthropic/claude-sonnet-5.6",
      "anthropic/claude-sonnet-5.5",
    ]) {
      const result = getClient(model);
      if ("error" in result) throw new Error(result.error);
      assert.equal(result.type, "deni", model);
      assert.equal(result.providerName, "deni-ai");
      assert.equal(result.client.baseURL, "https://api.deniai.app/v1");
      assert.equal(result.client.apiKey, "deni_test_key_0123456789");
    }
  });

  test("follows DENI_AI_API_BASE_URL", () => {
    process.env.DENI_AI_API_BASE_URL = "https://deni.test/v1/";
    try {
      const result = getClient("anthropic/claude-opus-5.5");
      if ("error" in result) throw new Error(result.error);
      assert.equal(result.client.baseURL, "https://deni.test/v1");
    } finally {
      delete process.env.DENI_AI_API_BASE_URL;
    }
  });

  test("requires DENI_AI_API_KEY", () => {
    delete process.env.DENI_AI_API_KEY;
    try {
      assert.deepEqual(getClient("openai/gpt-6-luna"), {
        error: "DENI_AI_API_KEY is required",
      });
    } finally {
      process.env.DENI_AI_API_KEY = "deni_test_key_0123456789";
    }
  });
});

describe("toDeniResponsesRequest", () => {
  test("sends the Responses request as it is, with the model's output limit", () => {
    const request = {
      model: "openai/gpt-6-luna",
      instructions: "be brief",
      input: [
        { role: "user", content: [{ type: "input_text", text: "hi" }] },
        { type: "message", role: "assistant", content: [{ type: "output_text", text: "ok" }] },
        {
          role: "user",
          content: [{ type: "input_image", image_url: "data:image/png;base64,AA", detail: "low" }],
        },
      ],
      stream: true,
      reasoning: { effort: "high", context: "all_turns" },
      include: ["reasoning.encrypted_content"],
      store: false,
      prompt_cache_key: "thread-1",
      text: { verbosity: "low" },
      parallel_tool_calls: true,
      tools: [{ type: "function", name: "shell", parameters: { type: "object" } }],
      tool_choice: { type: "function", name: "shell" },
    };
    assert.deepEqual(toDeniResponsesRequest(request), { ...request, max_output_tokens: 128_000 });
  });

  test("keeps the tools Codex declares in an additional_tools input item", () => {
    const input = [
      {
        type: "additional_tools",
        id: "at_1",
        role: "developer",
        tools: [
          { type: "namespace", name: "clock", tools: [{ type: "function", name: "sleep" }] },
          { type: "custom", name: "exec", format: { type: "grammar" } },
        ],
      },
      { type: "message", role: "user", content: [{ type: "input_text", text: "hi" }] },
    ];
    const sent = toDeniResponsesRequest({
      model: "openai/gpt-6-luna",
      input,
      tool_choice: "auto",
    });
    assert.deepEqual(sent.input, input);
    // The item declares tools, so the tool_choice stays.
    assert.equal(sent.tool_choice, "auto");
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
