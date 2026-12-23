import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  claudeToolName,
  decodeClaudeThinking,
  encodeClaudeThinking,
  isClaudeReasoningItem,
  toClaudeMessages,
  toClaudeMessagesRequest,
  toClaudeTools,
} from "../utils/agent/claudeResponsesRequest";
import {
  ClaudeResponseStream,
  KEEP_ALIVE_INTERVAL_MS,
  claudeMessageToResponse,
  toResponsesUsage,
  type ClaudeResponseContext,
} from "../utils/agent/claudeResponsesOutput";
import type { ResponsesRequest } from "../utils/agent/types";

const MODEL = "anthropic/claude-sonnet-5.5";

const TOOLS = [
  { type: "function", name: "Read", description: "Read a file", parameters: { type: "object" } },
  { type: "custom", name: "apply_patch", description: "Patch files" },
  {
    type: "namespace",
    name: "mcp.files",
    description: "Files",
    tools: [{ type: "function", name: "list", parameters: { type: "object" } }],
  },
  { type: "web_search" },
];

function contextOf(request: Partial<ResponsesRequest> = {}): ClaudeResponseContext {
  const body = { model: MODEL, tools: TOOLS, ...request } as ResponsesRequest;
  return {
    request: body,
    toolNames: toClaudeTools(body.tools ?? [], []).toolNames,
    createdAt: 1_700_000_000,
  };
}

/** Claude's reply to "read a.txt": thinking, text, then two tool calls. */
const REPLY = {
  id: "msg_01Abc",
  type: "message",
  role: "assistant",
  model: "claude-sonnet-5-5",
  content: [
    { type: "thinking", thinking: "The user wants a.txt.", signature: "sig-1" },
    { type: "text", text: "Reading it." },
    { type: "tool_use", id: "toolu_01", name: "Read", input: { path: "a.txt" } },
    { type: "tool_use", id: "toolu_02", name: "apply_patch", input: { input: "*** patch" } },
  ],
  stop_reason: "tool_use",
  usage: {
    input_tokens: 10,
    cache_read_input_tokens: 100,
    cache_creation_input_tokens: 20,
    output_tokens: 7,
  },
};

/** The same reply as Anthropic streams it. */
function streamOf(reply: typeof REPLY): unknown[] {
  const events: unknown[] = [
    {
      type: "message_start",
      message: { ...reply, content: [], stop_reason: null, usage: { input_tokens: 10 } },
    },
    { type: "ping" },
  ];
  reply.content.forEach((block, index) => {
    if (block.type === "thinking") {
      events.push(
        {
          type: "content_block_start",
          index,
          content_block: { type: "thinking", thinking: "", signature: "" },
        },
        {
          type: "content_block_delta",
          index,
          delta: { type: "thinking_delta", thinking: block.thinking!.slice(0, 5) },
        },
        {
          type: "content_block_delta",
          index,
          delta: { type: "thinking_delta", thinking: block.thinking!.slice(5) },
        },
        {
          type: "content_block_delta",
          index,
          delta: { type: "signature_delta", signature: block.signature },
        },
      );
    } else if (block.type === "text") {
      events.push(
        { type: "content_block_start", index, content_block: { type: "text", text: "" } },
        { type: "content_block_delta", index, delta: { type: "text_delta", text: block.text } },
      );
    } else {
      const json = JSON.stringify(block.input);
      events.push(
        {
          type: "content_block_start",
          index,
          content_block: { type: "tool_use", id: block.id, name: block.name, input: {} },
        },
        {
          type: "content_block_delta",
          index,
          delta: { type: "input_json_delta", partial_json: json.slice(0, 4) },
        },
        {
          type: "content_block_delta",
          index,
          delta: { type: "input_json_delta", partial_json: json.slice(4) },
        },
      );
    }
    events.push({ type: "content_block_stop", index });
  });
  events.push(
    {
      type: "message_delta",
      delta: { stop_reason: reply.stop_reason },
      usage: {
        output_tokens: reply.usage.output_tokens,
        cache_read_input_tokens: reply.usage.cache_read_input_tokens,
        cache_creation_input_tokens: reply.usage.cache_creation_input_tokens,
      },
    },
    { type: "message_stop" },
  );
  return events;
}

describe("Responses input as Claude's messages", () => {
  test("instructions and the opening system messages are the system prompt; later ones stay in place", () => {
    const { system, messages } = toClaudeMessages(
      [
        { role: "developer", content: "Be brief." },
        { role: "user", content: [{ type: "input_text", text: "hi" }] },
        { type: "message", role: "assistant", content: [{ type: "output_text", text: "hello" }] },
        { role: "developer", content: "The sandbox is now read-only." },
        { role: "user", content: "ok" },
      ],
      "You are Flixa.",
    );
    assert.equal(system, "You are Flixa.\n\nBe brief.");
    assert.deepEqual(messages, [
      { role: "user", content: [{ type: "text", text: "hi" }] },
      { role: "assistant", content: [{ type: "text", text: "hello" }] },
      {
        role: "user",
        content: [
          { type: "text", text: "<system>\nThe sandbox is now read-only.\n</system>" },
          { type: "text", text: "ok" },
        ],
      },
    ]);
  });

  test("images, files and tool outputs keep their content", () => {
    const { messages } = toClaudeMessages([
      {
        role: "user",
        content: [
          { type: "input_image", image_url: "data:image/png;base64,AAAA" },
          { type: "input_image", image_url: "https://example.com/a.png" },
          { type: "input_file", filename: "a.pdf", file_data: "data:application/pdf;base64,BBBB" },
        ],
      },
      { type: "function_call", call_id: "call.1", name: "Read", arguments: '{"path":"a"}' },
      {
        type: "function_call_output",
        call_id: "call.1",
        output: [{ type: "input_text", text: "contents" }],
      },
    ]);
    assert.deepEqual(messages, [
      {
        role: "user",
        content: [
          { type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } },
          { type: "image", source: { type: "url", url: "https://example.com/a.png" } },
          {
            type: "document",
            source: { type: "base64", media_type: "application/pdf", data: "BBBB" },
            title: "a.pdf",
          },
        ],
      },
      {
        role: "assistant",
        content: [{ type: "tool_use", id: "call_1", name: "Read", input: { path: "a" } }],
      },
      {
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: "call_1",
            content: [{ type: "text", text: "contents" }],
          },
        ],
      },
    ]);
  });

  test("every tool call is answered right after it, results first; strays are left out", () => {
    const { messages } = toClaudeMessages([
      { role: "user", content: "go" },
      { type: "function_call", call_id: "a", name: "Read", arguments: "{}" },
      { type: "function_call", call_id: "b", name: "Read", arguments: "not json" },
      { role: "user", content: "stop" },
      { type: "function_call_output", call_id: "b", output: "B" },
      { type: "function_call_output", call_id: "zzz", output: "stray" },
      { type: "function_call", call_id: "c", name: "Read", arguments: "{}" },
    ]);
    assert.deepEqual(messages, [
      { role: "user", content: [{ type: "text", text: "go" }] },
      {
        role: "assistant",
        content: [
          { type: "tool_use", id: "a", name: "Read", input: {} },
          { type: "tool_use", id: "b", name: "Read", input: {} },
        ],
      },
      {
        role: "user",
        content: [
          { type: "tool_result", tool_use_id: "a", content: "No result.", is_error: true },
          { type: "tool_result", tool_use_id: "b", content: "B" },
          { type: "text", text: "stop" },
        ],
      },
      { role: "assistant", content: [{ type: "tool_use", id: "c", name: "Read", input: {} }] },
      {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: "c", content: "No result.", is_error: true }],
      },
    ]);
  });

  test("another model's reasoning is left out; damaged thinking too", () => {
    const { messages } = toClaudeMessages([
      { role: "user", content: "hi" },
      { type: "reasoning", summary: [], encrypted_content: "gAAAA-openai" },
      { type: "reasoning", summary: [], encrypted_content: "claude.v1.not-base64-json" },
      { type: "message", role: "assistant", content: "hello" },
    ]);
    assert.deepEqual(messages[1], {
      role: "assistant",
      content: [{ type: "text", text: "hello" }],
    });
  });

  test("thinking survives its trip through a reasoning item", () => {
    const block = { type: "thinking", thinking: "考え中 🤔", signature: "sig+/=" } as const;
    assert.deepEqual(decodeClaudeThinking(encodeClaudeThinking(block)), block);
    const redacted = { type: "redacted_thinking", data: "opaque" } as const;
    assert.deepEqual(decodeClaudeThinking(encodeClaudeThinking(redacted)), redacted);
    // Recognized, so a request for another model can leave it out.
    const item = { type: "reasoning", summary: [], encrypted_content: encodeClaudeThinking(block) };
    assert.equal(isClaudeReasoningItem(item), true);
    assert.equal(isClaudeReasoningItem({ ...item, encrypted_content: "gAAAA-openai" }), false);
  });
});

describe("Responses tools as Claude's tools", () => {
  test("function, custom and namespace tools are declared; hosted tools are not", () => {
    const { tools, toolNames } = toClaudeTools(TOOLS, [
      {
        type: "additional_tools",
        role: "developer",
        tools: [{ type: "function", name: "Late", parameters: { type: "object" } }],
      },
    ]);
    assert.deepEqual(
      tools.map((tool) => tool.name),
      ["Read", "apply_patch", "mcp_files__list", "Late"],
    );
    assert.deepEqual(tools[1]!.input_schema, {
      type: "object",
      properties: { input: { type: "string" } },
      required: ["input"],
    });
    assert.deepEqual(toolNames.get("mcp_files__list"), {
      kind: "function",
      name: "list",
      namespace: "mcp.files",
    });
    assert.equal(claudeToolName("list", "mcp.files"), "mcp_files__list");
  });
});

describe("the Messages request of a Responses request", () => {
  test("effort, output limit, tool choice and the thinking settings", () => {
    const { body, betas } = toClaudeMessagesRequest(
      {
        model: MODEL,
        instructions: "You are Flixa.",
        tools: TOOLS as ResponsesRequest["tools"],
        tool_choice: "required",
        parallel_tool_calls: false,
        reasoning: { effort: "minimal" },
        temperature: 0.2,
        stream: true,
        text: { format: { type: "json_schema", name: "out", schema: { type: "object" } } },
      },
      [{ role: "user", content: "hi" }],
    );
    assert.deepEqual(betas, ["thinking-binding-controls-2026-08-01"]);
    assert.equal(body.max_tokens, 64_000);
    assert.equal(body.stream, true);
    assert.deepEqual(body.system, [{ type: "text", text: "You are Flixa." }]);
    assert.deepEqual(body.thinking, {
      type: "adaptive",
      display: "summarized",
      block_binding: { prefix_mismatch_behavior: "drop_block" },
    });
    assert.deepEqual(body.output_config, {
      effort: "low",
      format: { type: "json_schema", schema: { type: "object" } },
    });
    // A forced tool call is refused by Claude's current models: left to the model.
    assert.deepEqual(body.tool_choice, { type: "auto", disable_parallel_tool_use: true });
    assert.equal("temperature" in body, false);
  });

  test("the output limit never exceeds the model's", () => {
    const { body } = toClaudeMessagesRequest({ model: MODEL, max_output_tokens: 10_000_000 }, [
      { role: "user", content: "hi" },
    ]);
    assert.equal(body.max_tokens, 128_000);
    assert.equal(body.tools, undefined);
    assert.equal(body.tool_choice, undefined);
  });
});

describe("Claude's reply as a Responses response", () => {
  test("one output item per block, under the client's tool names", () => {
    const response = claudeMessageToResponse(REPLY, contextOf());
    assert.equal(response.id, "resp_01Abc");
    assert.equal(response.object, "response");
    assert.equal(response.status, "completed");
    assert.equal(response.model, MODEL);
    assert.deepEqual(response.output, [
      {
        id: "rs_01Abc_0",
        type: "reasoning",
        summary: [{ type: "summary_text", text: "The user wants a.txt." }],
        encrypted_content: encodeClaudeThinking({
          type: "thinking",
          thinking: "The user wants a.txt.",
          signature: "sig-1",
        }),
      },
      {
        id: "msg_01Abc_1",
        type: "message",
        role: "assistant",
        status: "completed",
        content: [{ type: "output_text", text: "Reading it.", annotations: [] }],
      },
      {
        id: "fc_01Abc_2",
        type: "function_call",
        call_id: "toolu_01",
        name: "Read",
        arguments: '{"path":"a.txt"}',
        status: "completed",
      },
      {
        id: "ctc_01Abc_3",
        type: "custom_tool_call",
        call_id: "toolu_02",
        name: "apply_patch",
        input: "*** patch",
      },
    ]);
    assert.deepEqual(response.usage, {
      input_tokens: 130,
      input_tokens_details: { cached_tokens: 100, cache_write_tokens: 20 },
      output_tokens: 7,
      output_tokens_details: { reasoning_tokens: 0 },
      total_tokens: 137,
    });
  });

  test("a namespaced tool call names its namespace", () => {
    const response = claudeMessageToResponse(
      {
        ...REPLY,
        content: [{ type: "tool_use", id: "toolu_03", name: "mcp_files__list", input: {} }],
      },
      contextOf(),
    );
    assert.deepEqual(response.output, [
      {
        id: "fc_01Abc_0",
        type: "function_call",
        call_id: "toolu_03",
        name: "list",
        namespace: "mcp.files",
        arguments: "{}",
        status: "completed",
      },
    ]);
  });

  test("a reply cut at the output limit, or declined, is incomplete", () => {
    const cut = claudeMessageToResponse({ ...REPLY, stop_reason: "max_tokens" }, contextOf());
    assert.equal(cut.status, "incomplete");
    assert.deepEqual(cut.incomplete_details, { reason: "max_output_tokens" });
    const declined = claudeMessageToResponse(
      { ...REPLY, content: [], stop_reason: "refusal" },
      contextOf(),
    );
    assert.equal(declined.status, "incomplete");
    assert.deepEqual(declined.incomplete_details, { reason: "content_filter" });
  });

  test("a reply that never matched the request's schema is incomplete", () => {
    const unmatched = claudeMessageToResponse(
      { ...REPLY, stop_reason: "schema_enforcement_failed" },
      contextOf(),
    );
    assert.equal(unmatched.status, "incomplete");
    assert.deepEqual(unmatched.incomplete_details, { reason: "max_output_tokens" });
  });

  test("usage with nothing reported is all zeros", () => {
    assert.equal(toResponsesUsage(undefined).total_tokens, 0);
  });
});

describe("Claude's stream as a Responses stream", () => {
  function run(events: unknown[], context = contextOf()) {
    const writer = new ClaudeResponseStream(context);
    const out = [...events.flatMap((event) => writer.push(event)), ...writer.end()];
    return { writer, out };
  }

  test("the streamed reply ends as the same response as the complete one", () => {
    const { writer, out } = run(streamOf(REPLY));
    const last = out[out.length - 1]!;
    assert.equal(last.type, "response.completed");
    assert.deepEqual(last.type === "response.completed" && { ...last.response }, {
      ...claudeMessageToResponse(REPLY, contextOf()),
    });
    // Anthropic's own numbers, for metering.
    assert.deepEqual(writer.usage, REPLY.usage);
    assert.deepEqual(
      out.map((event) => event.sequence_number),
      out.map((_, index) => index),
    );
  });

  test("events arrive in the order a Responses client expects", () => {
    const { out } = run(streamOf(REPLY));
    assert.deepEqual(
      out.map((event) => event.type),
      [
        "response.created",
        "response.in_progress",
        "response.output_item.added",
        "response.reasoning_summary_part.added",
        "response.reasoning_summary_text.delta",
        "response.reasoning_summary_text.delta",
        "response.reasoning_summary_text.done",
        "response.reasoning_summary_part.done",
        "response.output_item.done",
        "response.output_item.added",
        "response.content_part.added",
        "response.output_text.delta",
        "response.output_text.done",
        "response.content_part.done",
        "response.output_item.done",
        "response.output_item.added",
        "response.function_call_arguments.delta",
        "response.function_call_arguments.delta",
        "response.function_call_arguments.done",
        "response.output_item.done",
        "response.output_item.added",
        "response.custom_tool_call_input.done",
        "response.output_item.done",
        "response.completed",
      ],
    );
    const added = out.find(
      (event) => event.type === "response.output_item.added" && event.item.type === "function_call",
    );
    assert.deepEqual(added?.type === "response.output_item.added" && added.item, {
      id: "fc_01Abc_2",
      type: "function_call",
      call_id: "toolu_01",
      name: "Read",
      arguments: "",
      status: "in_progress",
    });
  });

  test("a client hears that the reply goes on while Claude thinks without a summary", () => {
    let now = 0;
    const writer = new ClaudeResponseStream(contextOf(), () => now);
    // As Claude Opus 5.6 and Claude Sonnet 5.6 think: an empty delta a second, the summary last.
    const [start, ping, open, ...rest] = streamOf(REPLY);
    const out = [start, ping, open].flatMap((event) => writer.push(event));
    const opened = out.length;
    const seconds = (3 * KEEP_ALIVE_INTERVAL_MS) / 1000;
    for (let second = 1; second <= seconds; second += 1) {
      now = second * 1000;
      out.push(
        ...writer.push({
          type: "content_block_delta",
          index: 0,
          delta: { type: "thinking_delta", thinking: "" },
        }),
      );
    }
    assert.deepEqual(
      out.slice(opened).map((event) => event.type),
      ["response.in_progress", "response.in_progress", "response.in_progress"],
    );

    // The reply itself is the one a stream without the wait gives.
    out.push(...rest.flatMap((event) => writer.push(event)), ...writer.end());
    const last = out[out.length - 1]!;
    assert.deepEqual(last.type === "response.completed" && { ...last.response }, {
      ...claudeMessageToResponse(REPLY, contextOf()),
    });
    assert.deepEqual(
      out.map((event) => event.sequence_number),
      out.map((_, index) => index),
    );
  });

  test("an upstream error, or a stream that just stops, fails the response without its words", () => {
    const events = streamOf(REPLY).slice(0, 8);
    for (const tail of [
      [{ type: "error", error: { type: "overloaded_error", message: "secret upstream text" } }],
      [],
    ]) {
      const { out } = run([...events, ...tail]);
      const last = out[out.length - 1]!;
      assert.equal(last.type, "response.failed");
      assert.equal(JSON.stringify(out).includes("secret upstream text"), false);
      assert.equal(last.type === "response.failed" && last.response.error?.code, "server_error");
      // What was open is closed first, so the client holds whole items.
      assert.equal(out[out.length - 2]!.type, "response.output_item.done");
    }
  });
});

describe("a conversation that grows keeps what Claude already saw", () => {
  const instructions = "You are Flixa.";
  const first: unknown[] = [
    { role: "developer", content: "Be brief." },
    { role: "user", content: [{ type: "input_text", text: "read a.txt" }] },
  ];

  /** The client's next input: its own, the reply's output items as received, the results. */
  function nextInput(output: unknown[]): unknown[] {
    return [
      ...first,
      ...structuredClone(output),
      { type: "function_call_output", call_id: "toolu_01", output: "contents of a.txt" },
      { type: "custom_tool_call_output", call_id: "toolu_02", output: "patched" },
      { role: "user", content: "thanks" },
    ];
  }

  for (const [name, output] of [
    ["complete", () => claudeMessageToResponse(REPLY, contextOf()).output],
    [
      "streamed",
      () => {
        const writer = new ClaudeResponseStream(contextOf());
        const out = streamOf(REPLY).flatMap((event) => writer.push(event));
        const last = out[out.length - 1]!;
        return last.type === "response.completed" ? last.response.output : [];
      },
    ],
  ] as const) {
    test(`the ${name} reply goes back to Claude block for block, after an unchanged prefix`, () => {
      const before = toClaudeMessages(first, instructions);
      const after = toClaudeMessages(nextInput(output()), instructions);

      assert.equal(after.system, before.system);
      assert.deepEqual(after.messages.slice(0, before.messages.length), before.messages);
      // Claude's own turn, exactly: thinking with its signature, text, tool calls.
      assert.deepEqual(after.messages[before.messages.length], {
        role: "assistant",
        content: REPLY.content,
      });
      assert.deepEqual(after.messages[before.messages.length + 1], {
        role: "user",
        content: [
          { type: "tool_result", tool_use_id: "toolu_01", content: "contents of a.txt" },
          { type: "tool_result", tool_use_id: "toolu_02", content: "patched" },
          { type: "text", text: "thanks" },
        ],
      });
    });
  }

  test("the same request converts to the same bytes every time", () => {
    const request = (): string =>
      JSON.stringify(
        toClaudeMessagesRequest(
          { model: MODEL, instructions, tools: TOOLS as ResponsesRequest["tools"] },
          nextInput(claudeMessageToResponse(REPLY, contextOf()).output),
        ).body,
      );
    assert.equal(request(), request());
  });
});
