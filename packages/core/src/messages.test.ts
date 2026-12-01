import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { runAgentLoop } from "./agent-loop";
import { isAnthropicModel, toAnthropicMessages, turnFromMessage } from "./messages";
import { createNodeToolHost } from "./node/index";
import { buildResponseBody, createResponse } from "./responses";
import { createScriptedFetch, sse, type ScriptedReply } from "./test-helpers";
import { CORE_TOOLS } from "./tools/index";
import type { ToolHost } from "./types";

/** A streamed Claude reply, like Anthropic's Messages SSE. */
function claudeTurn(options: {
  thinking?: { text: string; signature: string };
  text?: string;
  toolUse?: { id: string; name: string; input: Record<string, unknown> };
  stopReason?: string;
}): ScriptedReply {
  const events: Array<Record<string, unknown>> = [
    {
      type: "message_start",
      message: {
        id: "msg_1",
        type: "message",
        role: "assistant",
        content: [],
        usage: { input_tokens: 10, cache_read_input_tokens: 90, output_tokens: 1 },
      },
    },
  ];
  let index = 0;
  if (options.thinking) {
    events.push(
      { type: "content_block_start", index, content_block: { type: "thinking", thinking: "" } },
      {
        type: "content_block_delta",
        index,
        delta: { type: "thinking_delta", thinking: options.thinking.text },
      },
      {
        type: "content_block_delta",
        index,
        delta: { type: "signature_delta", signature: options.thinking.signature },
      },
      { type: "content_block_stop", index },
    );
    index += 1;
  }
  if (options.text) {
    events.push(
      { type: "content_block_start", index, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index, delta: { type: "text_delta", text: options.text } },
      { type: "content_block_stop", index },
    );
    index += 1;
  }
  if (options.toolUse) {
    const json = JSON.stringify(options.toolUse.input);
    events.push(
      {
        type: "content_block_start",
        index,
        content_block: {
          type: "tool_use",
          id: options.toolUse.id,
          name: options.toolUse.name,
          input: {},
        },
      },
      {
        type: "content_block_delta",
        index,
        delta: { type: "input_json_delta", partial_json: json.slice(0, 5) },
      },
      {
        type: "content_block_delta",
        index,
        delta: { type: "input_json_delta", partial_json: json.slice(5) },
      },
      { type: "content_block_stop", index },
    );
  }
  events.push(
    {
      type: "message_delta",
      delta: { stop_reason: options.stopReason ?? (options.toolUse ? "tool_use" : "end_turn") },
      usage: { output_tokens: 20 },
    },
    { type: "message_stop" },
  );
  return sse(events);
}

let root: string;
let host: ToolHost;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "flixa-core-messages-"));
  writeFileSync(join(root, "notes.txt"), "draft\n");
  host = createNodeToolHost({ workspaceRoot: root, ripgrepPath: join(root, "no-rg") });
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("Claude on the Messages API", () => {
  test("recognizes Claude models", () => {
    expect(isAnthropicModel("anthropic/claude-sonnet-5.5")).toBe(true);
    expect(isAnthropicModel("claude-haiku-5-5")).toBe(true);
    expect(isAnthropicModel("openai/gpt-6-luna")).toBe(false);
  });

  test("a tool loop sends Anthropic requests and hands Claude's thinking back", async () => {
    const scripted = createScriptedFetch([
      claudeTurn({
        thinking: { text: "Read it first.", signature: "sig-1" },
        toolUse: { id: "toolu_1", name: "Read", input: { file_path: "notes.txt" } },
      }),
      claudeTurn({ text: "The notes say draft." }),
    ]);
    const reasoning: string[] = [];
    const result = await runAgentLoop({
      client: {
        apiKey: "test-key",
        baseUrl: "http://127.0.0.1:9/v1/agent",
        fetch: scripted.fetch,
      },
      model: "anthropic/claude-sonnet-5.5",
      instructions: "You are a test agent.",
      input: [{ role: "user", content: "What do the notes say?" }],
      tools: CORE_TOOLS,
      host,
      approval: "SAFE_APPROVE",
      reasoningEffort: "high",
      onEvent: (event) => {
        if (event.type === "reasoning_delta") reasoning.push(event.delta);
      },
    });

    expect(result.finalText).toBe("The notes say draft.");
    expect(reasoning.join("")).toBe("Read it first.");
    expect(result.usage).toEqual({ input_tokens: 100, output_tokens: 20, total_tokens: 120 });

    const [first, second] = scripted.requests;
    expect(first!.url).toBe("http://127.0.0.1:9/v1/agent/messages");
    expect(first!.headers["authorization"]).toBe("Bearer test-key");
    expect(first!.headers["anthropic-version"]).toBe("2023-06-01");
    expect(first!.body).toMatchObject({
      model: "anthropic/claude-sonnet-5.5",
      max_tokens: 64_000,
      system: [{ type: "text", text: "You are a test agent." }],
      messages: [{ role: "user", content: [{ type: "text", text: "What do the notes say?" }] }],
      tool_choice: { type: "auto" },
      thinking: { type: "adaptive", display: "summarized" },
      output_config: { effort: "high" },
      cache_control: { type: "ephemeral" },
      stream: true,
    });
    const tools = first!.body["tools"] as Array<Record<string, unknown>>;
    expect(tools.find((tool) => tool["name"] === "Read")).toMatchObject({
      input_schema: { type: "object" },
    });
    expect(first!.body).not.toHaveProperty("input");

    // The tool loop goes on with the signed thinking, the tool use and its result.
    const messages = second!.body["messages"] as Array<Record<string, unknown>>;
    expect(messages[1]).toEqual({
      role: "assistant",
      content: [
        { type: "thinking", thinking: "Read it first.", signature: "sig-1" },
        { type: "tool_use", id: "toolu_1", name: "Read", input: { file_path: "notes.txt" } },
      ],
    });
    expect(messages[2]).toMatchObject({
      role: "user",
      content: [{ type: "tool_result", tool_use_id: "toolu_1" }],
    });
    expect(JSON.stringify(messages[2])).toContain("draft");

    // Claude's thinking stays out of a request to another model.
    const openai = buildResponseBody({ model: "openai/gpt-6-luna", input: result.items }, true);
    expect(JSON.stringify(openai["input"])).not.toContain("sig-1");
    expect(openai["input"]).toContainEqual({
      type: "function_call",
      call_id: "toolu_1",
      name: "Read",
      arguments: JSON.stringify({ file_path: "notes.txt" }),
    });
  });

  test("a one-off request reads a whole message", async () => {
    const scripted = createScriptedFetch([
      {
        kind: "json",
        payload: {
          id: "msg_2",
          type: "message",
          role: "assistant",
          content: [{ type: "text", text: "A title" }],
          stop_reason: "end_turn",
          usage: { input_tokens: 5, output_tokens: 2 },
        },
      },
    ]);
    const turn = await createResponse(
      { apiKey: "k", baseUrl: "http://127.0.0.1:9/v1/agent", fetch: scripted.fetch },
      { model: "anthropic/claude-haiku-5.5", input: [{ role: "user", content: "Name this." }] },
    );
    expect(turn.text).toBe("A title");
    expect(scripted.requests[0]!.body).toMatchObject({ max_tokens: 16_000, stream: false });
    expect(scripted.requests[0]!.body).not.toHaveProperty("thinking");
  });
});

describe("toAnthropicMessages", () => {
  test("keeps Claude's thinking for the turn being worked on only", () => {
    const thinking = (signature: string) => ({
      type: "reasoning",
      anthropic_thinking: "thinking",
      summary: [{ type: "summary_text", text: "plan" }],
      encrypted_content: signature,
    });
    const input = [
      { role: "user", content: "first" },
      thinking("old"),
      { type: "message", role: "assistant", content: "done" },
      { role: "user", content: "second" },
      thinking("current"),
      { type: "function_call", call_id: "c1", name: "Read", arguments: "{}" },
      { type: "function_call_output", call_id: "c1", output: "text" },
    ];
    const { messages } = toAnthropicMessages(input, { keepThinking: true });
    expect(JSON.stringify(messages)).not.toContain("old");
    expect(messages[3]!.content[0]).toEqual({
      type: "thinking",
      thinking: "plan",
      signature: "current",
    });
    // Without thinking in the request, no thinking goes back.
    expect(
      JSON.stringify(toAnthropicMessages(input, { keepThinking: false }).messages),
    ).not.toContain("current");
  });

  test("leaves OpenAI's reasoning out and answers tool uses left without a result", () => {
    const { system, messages } = toAnthropicMessages(
      [
        { role: "developer", content: "Be brief." },
        { role: "user", content: [{ type: "input_text", text: "look" }] },
        { type: "reasoning", id: "rs_1", encrypted_content: "openai-blob", summary: [] },
        { type: "function_call", call_id: "c1", name: "Bash", arguments: '{"command":"ls"}' },
      ],
      { keepThinking: true },
    );
    expect(system).toBe("Be brief.");
    expect(JSON.stringify(messages)).not.toContain("openai-blob");
    expect(messages).toEqual([
      { role: "user", content: [{ type: "text", text: "look" }] },
      {
        role: "assistant",
        content: [{ type: "tool_use", id: "c1", name: "Bash", input: { command: "ls" } }],
      },
      {
        role: "user",
        content: [
          { type: "tool_result", tool_use_id: "c1", content: "No result.", is_error: true },
        ],
      },
    ]);
  });

  test("sends images as image blocks", () => {
    const { messages } = toAnthropicMessages(
      [
        {
          role: "user",
          content: [
            { type: "input_text", text: "what is this" },
            { type: "input_image", image_url: "data:image/png;base64,AAAA" },
          ],
        },
      ],
      { keepThinking: false },
    );
    expect(messages[0]!.content[1]).toEqual({
      type: "image",
      source: { type: "base64", media_type: "image/png", data: "AAAA" },
    });
  });

  test("reads a reply cut at the output limit as incomplete", () => {
    expect(
      turnFromMessage({ content: [{ type: "text", text: "par" }], stop_reason: "max_tokens" })
        .status,
    ).toBe("incomplete");
  });
});
