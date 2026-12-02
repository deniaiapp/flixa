import type * as Beta from "@anthropic-ai/sdk/resources/beta/messages/messages";
import type { ResponsesRequest } from "./types";
import { getModelDefinition } from "./models";

/**
 * A Responses request for a Claude model, as the Anthropic Messages request Deni AI API
 * passes on to Anthropic.
 *
 * The conversion is a pure function of the request, and it is append-only: a conversation
 * that grows by appended input items converts to the same `system`, `tools` and `messages`
 * as before, followed by the new messages. Anthropic binds each thinking block and the
 * prompt cache to exactly that prefix, so nothing here depends on the time, on a random
 * value, or on the items that come after the one being converted:
 *
 * - `instructions` and the system/developer messages before the first other item are the
 *   system prompt. A later system/developer message stays where it is, as user text.
 * - Each item becomes blocks of a user or an assistant message, in order. The blocks of
 *   neighbouring items of one role share a message.
 * - Claude's thinking goes back as Claude wrote it (see `encodeClaudeThinking`).
 */

type Block = Beta.BetaContentBlockParam;
/** The blocks a message item or a tool's output holds: valid in a message and in a result. */
type InputBlock =
  | Beta.BetaTextBlockParam
  | Beta.BetaImageBlockParam
  | Beta.BetaRequestDocumentBlock;

export type ClaudeMessagesBody = Omit<Beta.MessageCreateParamsNonStreaming, "stream"> & {
  stream: boolean;
};

/** How the client declared a tool that Claude knows under `claudeName`. */
export interface ClaudeToolDeclaration {
  kind: "function" | "custom";
  name: string;
  namespace?: string;
}

export type ClaudeToolNames = Map<string, ClaudeToolDeclaration>;

export interface ClaudeMessagesRequest {
  body: ClaudeMessagesBody;
  /** The `anthropic-beta` header the body needs. */
  betas: string[];
  /** Claude's tool names, back to the client's declarations. */
  toolNames: ClaudeToolNames;
}

/** Lets a thinking block whose conversation the client changed be dropped, not refused. */
export const THINKING_BINDING_BETA = "thinking-binding-controls-2026-08-01";

/** Output limit when the client sets none: long non-streaming requests time out. */
const DEFAULT_STREAM_MAX_TOKENS = 64_000;
const DEFAULT_MAX_TOKENS = 16_000;

const CLAUDE_EFFORTS = new Set(["low", "medium", "high", "xhigh", "max"]);
const THINKING_PREFIX = "claude.v1.";
const NO_TOOL_RESULT = "No result.";
/** The one string argument of a custom (free-form) tool, which Claude takes as JSON. */
const CUSTOM_TOOL_INPUT = "input";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: string): Beta.BetaTextBlockParam {
  return { type: "text", text: value };
}

type ClaudeThinking =
  | { type: "thinking"; thinking: string; signature: string }
  | { type: "redacted_thinking"; data: string };

/**
 * Claude's thinking block as the `encrypted_content` of a Responses reasoning item. The
 * client hands the item back unread, so the block returns to Claude exactly as it was
 * written, whatever the client does with the item's summary.
 */
export function encodeClaudeThinking(block: ClaudeThinking): string {
  return THINKING_PREFIX + Buffer.from(JSON.stringify(block), "utf8").toString("base64url");
}

/** The thinking block of a reasoning item, or null for another model's reasoning. */
export function decodeClaudeThinking(encryptedContent: unknown): ClaudeThinking | null {
  if (typeof encryptedContent !== "string" || !encryptedContent.startsWith(THINKING_PREFIX)) {
    return null;
  }
  try {
    const block = JSON.parse(
      Buffer.from(encryptedContent.slice(THINKING_PREFIX.length), "base64url").toString("utf8"),
    ) as unknown;
    if (!isRecord(block)) return null;
    if (
      block.type === "thinking" &&
      typeof block.thinking === "string" &&
      typeof block.signature === "string" &&
      block.signature
    ) {
      return { type: "thinking", thinking: block.thinking, signature: block.signature };
    }
    if (block.type === "redacted_thinking" && typeof block.data === "string" && block.data) {
      return { type: "redacted_thinking", data: block.data };
    }
  } catch {
    // Not ours, or damaged on the way: Claude would refuse it, so it is left out.
  }
  return null;
}

/**
 * A reasoning item that holds Claude's thinking. Only Claude can read it back, so it is left
 * out of a request for another model (a conversation that moved on from Claude).
 */
export function isClaudeReasoningItem(item: unknown): boolean {
  return (
    isRecord(item) &&
    item.type === "reasoning" &&
    typeof item.encrypted_content === "string" &&
    item.encrypted_content.startsWith(THINKING_PREFIX)
  );
}

/** A tool's name as Claude takes it (letters, digits, `_` and `-`), with its namespace. */
export function claudeToolName(name: string, namespace?: string): string {
  return (namespace ? `${namespace}__${name}` : name).replace(/[^a-zA-Z0-9_-]/g, "_");
}

/** A call id as Claude takes it. Ids Claude wrote are unchanged. */
function claudeToolUseId(callId: string): string {
  return callId.replace(/[^a-zA-Z0-9_-]/g, "_");
}

function imageBlock(part: Record<string, unknown>): Beta.BetaImageBlockParam | null {
  const value = part.image_url ?? part.url;
  const url = isRecord(value) ? value.url : value;
  if (typeof url !== "string" || !url) return null;
  const data = /^data:([^;,]+);base64,(.*)$/s.exec(url);
  if (!data) {
    return { type: "image", source: { type: "url", url } };
  }
  return {
    type: "image",
    source: {
      type: "base64",
      media_type: data[1] as Beta.BetaBase64ImageSource["media_type"],
      data: data[2] ?? "",
    },
  };
}

function documentBlock(part: Record<string, unknown>): Beta.BetaRequestDocumentBlock | null {
  const title = typeof part.filename === "string" && part.filename ? part.filename : undefined;
  if (typeof part.file_url === "string" && part.file_url) {
    return { type: "document", source: { type: "url", url: part.file_url }, title };
  }
  if (typeof part.file_data !== "string" || !part.file_data) return null;
  const data = /^data:([^;,]+);base64,(.*)$/s.exec(part.file_data);
  const mediaType = data?.[1] ?? "application/pdf";
  const base64 = data?.[2] ?? part.file_data;
  if (mediaType.startsWith("text/")) {
    return {
      type: "document",
      source: {
        type: "text",
        media_type: "text/plain",
        data: Buffer.from(base64, "base64").toString("utf8"),
      },
      title,
    };
  }
  if (mediaType !== "application/pdf") return null;
  return {
    type: "document",
    source: { type: "base64", media_type: "application/pdf", data: base64 },
    title,
  };
}

/** The content of a message item (or of a tool's output) as Claude's blocks. */
function contentBlocks(content: unknown): InputBlock[] {
  if (typeof content === "string") {
    return content ? [text(content)] : [];
  }
  if (!Array.isArray(content)) return [];
  const blocks: InputBlock[] = [];
  for (const part of content) {
    if (typeof part === "string") {
      if (part) blocks.push(text(part));
      continue;
    }
    if (!isRecord(part)) continue;
    if (part.type === "input_image" || part.type === "image" || part.type === "image_url") {
      const image = imageBlock(part);
      if (image) blocks.push(image);
    } else if (part.type === "input_file") {
      const document = documentBlock(part);
      if (document) blocks.push(document);
    } else if (part.type === "refusal") {
      if (typeof part.refusal === "string" && part.refusal) blocks.push(text(part.refusal));
    } else if (typeof part.text === "string" && part.text) {
      blocks.push(text(part.text));
    }
  }
  return blocks;
}

function plainText(content: unknown): string {
  return contentBlocks(content)
    .flatMap((block) => (block.type === "text" ? [block.text] : []))
    .join("\n");
}

function toolResultContent(output: unknown): string | InputBlock[] {
  if (typeof output === "string") return output;
  if (Array.isArray(output)) {
    const blocks = contentBlocks(output);
    return blocks.length > 0 ? blocks : "";
  }
  return output === undefined || output === null ? "" : JSON.stringify(output);
}

function parseArguments(value: unknown): Record<string, unknown> {
  if (isRecord(value)) return value;
  if (typeof value !== "string" || !value.trim()) return {};
  try {
    const parsed = JSON.parse(value) as unknown;
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function callIdOf(item: Record<string, unknown>): string | null {
  const id = item.call_id ?? item.id;
  return typeof id === "string" && id ? claudeToolUseId(id) : null;
}

interface Turn {
  role: "user" | "assistant";
  content: Block[];
}

/**
 * The input items as Claude's messages, with the system prompt they open with.
 *
 * Claude takes a tool's results in the message right after the one that calls it, before
 * any other content of that message. A call with no result in the input (an interrupted
 * turn) is answered with an error result, and a result with no call is left out.
 */
export function toClaudeMessages(
  input: readonly unknown[],
  instructions?: string,
): { system: string; messages: Beta.BetaMessageParam[] } {
  const system: string[] = instructions ? [instructions] : [];
  const turns: Turn[] = [];
  let opening = true;

  const push = (role: Turn["role"], blocks: readonly Block[]): void => {
    if (blocks.length === 0) return;
    const last = turns[turns.length - 1];
    if (last?.role === role) {
      last.content.push(...blocks);
    } else {
      turns.push({ role, content: [...blocks] });
    }
  };

  for (const item of input) {
    if (typeof item === "string") {
      opening = false;
      if (item) push("user", [text(item)]);
      continue;
    }
    if (!isRecord(item)) continue;
    const type = typeof item.type === "string" ? item.type : "message";

    if (type === "message") {
      const role = item.role;
      if (role === "system" || role === "developer") {
        const value = plainText(item.content);
        if (!value) continue;
        if (opening) {
          system.push(value);
        } else {
          push("user", [text(`<system>\n${value}\n</system>`)]);
        }
        continue;
      }
      opening = false;
      if (role === "assistant") {
        push("assistant", contentBlocks(item.content));
      } else if (role === "user") {
        push("user", contentBlocks(item.content));
      }
      continue;
    }

    opening = false;
    if (type === "reasoning") {
      const thinking = decodeClaudeThinking(item.encrypted_content);
      if (thinking) push("assistant", [thinking]);
    } else if (type === "function_call" || type === "custom_tool_call") {
      const id = callIdOf(item);
      if (!id || typeof item.name !== "string") continue;
      push("assistant", [
        {
          type: "tool_use",
          id,
          name: claudeToolName(
            item.name,
            typeof item.namespace === "string" ? item.namespace : undefined,
          ),
          input:
            type === "custom_tool_call"
              ? { [CUSTOM_TOOL_INPUT]: typeof item.input === "string" ? item.input : "" }
              : parseArguments(item.arguments),
        },
      ]);
    } else if (type === "function_call_output" || type === "custom_tool_call_output") {
      const id = typeof item.call_id === "string" && item.call_id ? callIdOf(item) : null;
      if (id) {
        push("user", [
          { type: "tool_result", tool_use_id: id, content: toolResultContent(item.output) },
        ]);
      } else {
        // A result with no call id (some Codex tools): still context for the next turn.
        const content = toolResultContent(item.output);
        push("user", typeof content === "string" ? (content ? [text(content)] : []) : content);
      }
    }
  }

  return { system: system.join("\n\n"), messages: pairToolResults(turns) };
}

function pairToolResults(turns: readonly Turn[]): Beta.BetaMessageParam[] {
  const messages: Turn[] = [];
  const missing = (id: string): Beta.BetaToolResultBlockParam => ({
    type: "tool_result",
    tool_use_id: id,
    content: NO_TOOL_RESULT,
    is_error: true,
  });
  const callsOf = (turn: Turn | undefined): string[] =>
    turn?.role === "assistant"
      ? turn.content.flatMap((block) => (block.type === "tool_use" ? [block.id] : []))
      : [];

  for (const turn of turns) {
    if (turn.role === "assistant") {
      // The blocks of neighbouring assistant items share one turn, so the message before
      // this one is the user's (or has no calls) and no result is owed here.
      messages.push(turn);
      continue;
    }
    const calls = callsOf(messages[messages.length - 1]);
    const results = new Map<string, Beta.BetaToolResultBlockParam>();
    const rest: Block[] = [];
    for (const block of turn.content) {
      if (block.type !== "tool_result") {
        rest.push(block);
      } else if (calls.includes(block.tool_use_id) && !results.has(block.tool_use_id)) {
        results.set(block.tool_use_id, block);
      }
    }
    const content: Block[] = [...calls.map((id) => results.get(id) ?? missing(id)), ...rest];
    if (content.length > 0) messages.push({ role: "user", content });
  }

  // Calls the input ends on, with no result yet.
  const pending = callsOf(messages[messages.length - 1]);
  if (pending.length > 0) {
    messages.push({ role: "user", content: pending.map(missing) });
  }
  // Claude answers a user message.
  if (messages[0]?.role === "assistant") {
    messages.unshift({ role: "user", content: [text("(continued)")] });
  }
  return messages;
}

/**
 * The declared tools as Claude's. Function and custom tools, also inside a namespace and in
 * an `additional_tools` input item, are kept; OpenAI's hosted tools (web search, shell, …)
 * have no counterpart on this path and are left out.
 */
export function toClaudeTools(
  tools: readonly unknown[],
  input: readonly unknown[],
): { tools: Beta.BetaTool[]; toolNames: ClaudeToolNames } {
  const declared: Beta.BetaTool[] = [];
  const toolNames: ClaudeToolNames = new Map();

  const add = (tool: unknown, namespace?: string): void => {
    if (!isRecord(tool)) return;
    if (tool.type === "namespace" && typeof tool.name === "string" && Array.isArray(tool.tools)) {
      for (const inner of tool.tools) add(inner, tool.name);
      return;
    }
    if (tool.type !== "function" && tool.type !== "custom") return;
    // Chat Completions wraps the declaration in `function` / `custom`.
    const wrapped = isRecord(tool[tool.type]) ? (tool[tool.type] as Record<string, unknown>) : tool;
    const name = typeof tool.name === "string" ? tool.name : wrapped.name;
    if (typeof name !== "string" || !name) return;
    const claudeName = claudeToolName(name, namespace);
    if (toolNames.has(claudeName)) return;
    const description =
      typeof wrapped.description === "string" && wrapped.description
        ? wrapped.description
        : undefined;

    toolNames.set(claudeName, { kind: tool.type, name, ...(namespace ? { namespace } : {}) });
    if (tool.type === "custom") {
      declared.push({
        name: claudeName,
        description,
        input_schema: {
          type: "object",
          properties: { [CUSTOM_TOOL_INPUT]: { type: "string" } },
          required: [CUSTOM_TOOL_INPUT],
        },
      });
      return;
    }
    const parameters = isRecord(wrapped.parameters) ? wrapped.parameters : {};
    declared.push({
      name: claudeName,
      description,
      input_schema: { ...parameters, type: "object" },
    });
  };

  for (const tool of tools) add(tool);
  for (const item of input) {
    if (isRecord(item) && item.type === "additional_tools" && Array.isArray(item.tools)) {
      for (const tool of item.tools) add(tool);
    }
  }
  return { tools: declared, toolNames };
}

/** The string argument of a custom tool call, from the JSON Claude wrote for it. */
export function customToolInput(input: unknown): string {
  const value = isRecord(input) ? input[CUSTOM_TOOL_INPUT] : undefined;
  return typeof value === "string" ? value : "";
}

function toolChoiceOf(body: ResponsesRequest): Beta.BetaToolChoice | undefined {
  if (body.tool_choice === "none") return { type: "none" };
  // Claude's current models refuse a forced tool call, so `required` and a named function
  // are left to the model as well.
  return body.parallel_tool_calls === false
    ? { type: "auto", disable_parallel_tool_use: true }
    : undefined;
}

function outputConfigOf(body: ResponsesRequest): Beta.BetaOutputConfig | undefined {
  const config: Beta.BetaOutputConfig = {};
  const effort = body.reasoning?.effort ?? body.reasoning_effort;
  if (effort === "none" || effort === "minimal") {
    config.effort = "low";
  } else if (effort && CLAUDE_EFFORTS.has(effort)) {
    config.effort = effort;
  }
  const format = body.text?.format;
  if (format?.type === "json_schema" && isRecord(format.schema)) {
    config.format = { type: "json_schema", schema: format.schema };
  }
  return Object.keys(config).length > 0 ? config : undefined;
}

/**
 * The Messages request of a Responses request. `input` is the request's input as a flat
 * list of items. Sampling settings (`temperature`, `top_p`) are not passed on: Claude's
 * current models refuse them.
 */
export function toClaudeMessagesRequest(
  body: ResponsesRequest,
  input: readonly unknown[],
): ClaudeMessagesRequest {
  const stream = body.stream ?? false;
  const { system, messages } = toClaudeMessages(input, body.instructions);
  const { tools, toolNames } = toClaudeTools(body.tools ?? [], input);
  const toolChoice = tools.length > 0 ? toolChoiceOf(body) : undefined;
  const outputConfig = outputConfigOf(body);
  const limit = getModelDefinition(body.model)?.maxOutputTokens ?? DEFAULT_STREAM_MAX_TOKENS;

  return {
    body: {
      model: body.model,
      max_tokens: Math.min(
        body.max_output_tokens ??
          body.max_tokens ??
          (stream ? DEFAULT_STREAM_MAX_TOKENS : DEFAULT_MAX_TOKENS),
        limit,
      ),
      ...(system ? { system: [text(system)] } : {}),
      messages,
      ...(tools.length > 0 ? { tools } : {}),
      ...(toolChoice ? { tool_choice: toolChoice } : {}),
      thinking: {
        type: "adaptive",
        display: "summarized",
        // The client owns the history and may change it (a compaction, another model's
        // turn in between): Claude then drops the thinking it can no longer check and
        // carries on, where it would refuse the request.
        block_binding: { prefix_mismatch_behavior: "drop_block" },
      },
      ...(outputConfig ? { output_config: outputConfig } : {}),
      stream,
    },
    betas: [THINKING_BINDING_BETA],
    toolNames,
  };
}
