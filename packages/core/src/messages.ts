import { FlixaApiError, readFlixaApiError, resolveFlixaBaseUrl } from "@deniai/flixa-api-client";
import {
  readServerSentEvents,
  type FunctionCall,
  type ResponseItem,
  type ResponseRequest,
  type ResponsesClientConfig,
  type ResponseTurn,
  type ResponseUsage,
  type StreamCallbacks,
} from "./responses";
import { isRecord, parseToolArguments } from "./util";

/**
 * Claude models are called on Anthropic's Messages API (Flixa's `/v1/agent/messages`, passed
 * through to Anthropic as it is). The conversation stays a list of Responses items, as for
 * every other model; this module writes the request from them and reads Claude's reply back
 * into them. Claude's thinking is kept, with its signature, on a reasoning item marked
 * `anthropic_thinking`, so the next request can hand it back as Anthropic requires.
 */

const ANTHROPIC_VERSION = "2023-06-01";
/** Output limit when the caller sets none (every Claude model in the catalog allows 128K). */
const DEFAULT_STREAM_MAX_TOKENS = 64_000;
/** Non-streaming requests (summaries, reviews, titles) are short, and long ones time out. */
const DEFAULT_MAX_TOKENS = 16_000;
const ANTHROPIC_EFFORTS = new Set(["low", "medium", "high", "xhigh", "max"]);

type ContentBlock = Record<string, unknown>;
type AnthropicMessage = { role: "user" | "assistant"; content: ContentBlock[] };

/** Whether a model is served on the Messages API (`anthropic/…` or a `claude-…` id). */
export function isAnthropicModel(model: string): boolean {
  const normalized = model.toLowerCase();
  return normalized.startsWith("anthropic/") || normalized.startsWith("claude-");
}

/** A reasoning item that holds Claude's thinking (only Claude can read it back). */
export function isAnthropicReasoningItem(item: unknown): boolean {
  return isRecord(item) && item["type"] === "reasoning" && "anthropic_thinking" in item;
}

export function getMessagesUrl(config: ResponsesClientConfig): string {
  return `${resolveFlixaBaseUrl(config.baseUrl)}/messages`;
}

/** The Messages request for a Responses-style request: same conversation, Anthropic's format. */
export function buildMessagesBody(request: ResponseRequest, stream: boolean): ResponseItem {
  const effort =
    request.reasoningEffort && ANTHROPIC_EFFORTS.has(request.reasoningEffort)
      ? request.reasoningEffort
      : undefined;
  const { system, messages } = toAnthropicMessages(request.input, { keepThinking: !!effort });
  const instructions = [request.instructions, system].filter(Boolean).join("\n\n");
  const tools = request.tools ?? [];
  return {
    model: request.model,
    max_tokens:
      request.maxOutputTokens ?? (stream ? DEFAULT_STREAM_MAX_TOKENS : DEFAULT_MAX_TOKENS),
    ...(instructions ? { system: [{ type: "text", text: instructions }] } : {}),
    messages,
    ...(tools.length > 0
      ? {
          tools: tools.map((tool) => ({
            name: tool.name,
            description: tool.description,
            input_schema: tool.parameters,
          })),
          ...(request.toolChoice ? { tool_choice: { type: request.toolChoice } } : {}),
        }
      : {}),
    ...(effort
      ? {
          thinking: { type: "adaptive", display: "summarized" },
          output_config: { effort },
        }
      : {}),
    // Automatic prompt caching: the breakpoint follows the growing conversation.
    cache_control: { type: "ephemeral" },
    stream,
  };
}

/**
 * Responses items as Anthropic messages. `system`/`developer` items become system text;
 * OpenAI's reasoning (which Claude cannot read) and items Anthropic has no form for are left
 * out. Claude's thinking is kept for the turn being worked on (after the last user message
 * that is not a tool result) when thinking is on, since Anthropic binds a thinking block to
 * the conversation before it and needs it back only to continue a tool loop.
 */
export function toAnthropicMessages(
  input: readonly unknown[],
  options: { keepThinking: boolean },
): { system: string; messages: AnthropicMessage[] } {
  const systemParts: string[] = [];
  const messages: AnthropicMessage[] = [];
  const push = (role: "user" | "assistant", blocks: ContentBlock[]): void => {
    if (blocks.length === 0) return;
    const last = messages[messages.length - 1];
    if (last && last.role === role) {
      last.content.push(...blocks);
    } else {
      messages.push({ role, content: [...blocks] });
    }
  };

  for (const item of input) {
    if (!isRecord(item)) continue;
    const type = typeof item["type"] === "string" ? item["type"] : "message";
    const role = item["role"];

    if (type === "reasoning") {
      const block = thinkingBlock(item);
      if (block) push("assistant", [block]);
      continue;
    }
    if (type === "function_call") {
      const callId = callIdOf(item);
      if (!callId || typeof item["name"] !== "string") continue;
      const argumentsText =
        typeof item["arguments"] === "string"
          ? item["arguments"]
          : JSON.stringify(item["arguments"] ?? {});
      push("assistant", [
        {
          type: "tool_use",
          id: callId,
          name: item["name"],
          input: parseToolArguments(argumentsText),
        },
      ]);
      continue;
    }
    if (type === "function_call_output") {
      const callId = callIdOf(item);
      if (!callId) continue;
      push("user", [
        { type: "tool_result", tool_use_id: callId, content: toolResultContent(item["output"]) },
      ]);
      continue;
    }
    if (type !== "message") continue;

    if (role === "system" || role === "developer") {
      const text = plainText(item["content"]);
      if (text) systemParts.push(text);
      continue;
    }
    if (role === "assistant") {
      push("assistant", contentBlocks(item["content"]));
    } else if (role === "user") {
      push("user", contentBlocks(item["content"]));
    }
  }

  return { system: systemParts.join("\n\n"), messages: settle(messages, options.keepThinking) };
}

/**
 * Make the messages valid for Anthropic: every tool use answered by the next message and
 * every tool result answering one, tool results first in their message, and thinking only
 * where it is kept.
 */
function settle(messages: AnthropicMessage[], keepThinking: boolean): AnthropicMessage[] {
  const out: AnthropicMessage[] = [];
  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index] as AnthropicMessage;
    if (message.role === "assistant") {
      out.push(message);
      continue;
    }
    const previous = out[out.length - 1];
    const asked = new Set(
      previous?.role === "assistant"
        ? previous.content
            .filter((block) => block["type"] === "tool_use")
            .map((block) => block["id"])
        : [],
    );
    const results = message.content.filter(
      (block) => block["type"] === "tool_result" && asked.has(block["tool_use_id"]),
    );
    const answered = new Set(results.map((block) => block["tool_use_id"]));
    const missing = [...asked]
      .filter((id) => !answered.has(id))
      .map((id) => ({
        type: "tool_result",
        tool_use_id: id,
        content: "No result.",
        is_error: true,
      }));
    const rest = message.content.filter((block) => block["type"] !== "tool_result");
    const content = [...results, ...missing, ...rest];
    if (content.length > 0) out.push({ role: "user", content });
  }

  // A tool use the conversation ended on before its result (an interrupted turn).
  const last = out[out.length - 1];
  if (last?.role === "assistant") {
    const pending = last.content.filter((block) => block["type"] === "tool_use");
    if (pending.length > 0) {
      out.push({
        role: "user",
        content: pending.map((block) => ({
          type: "tool_result",
          tool_use_id: block["id"],
          content: "No result.",
          is_error: true,
        })),
      });
    }
  }

  let turnStart = keepThinking ? -1 : out.length;
  for (let index = out.length - 1; keepThinking && index >= 0; index -= 1) {
    const message = out[index] as AnthropicMessage;
    if (
      message.role === "user" &&
      !message.content.some((block) => block["type"] === "tool_result")
    ) {
      turnStart = index;
      break;
    }
  }
  return out.flatMap((message, index) => {
    if (message.role !== "assistant" || index > turnStart) return [message];
    const content = message.content.filter(
      (block) => block["type"] !== "thinking" && block["type"] !== "redacted_thinking",
    );
    return content.length > 0 ? [{ ...message, content }] : [];
  });
}

function callIdOf(item: Record<string, unknown>): string | undefined {
  const id = item["call_id"] ?? item["id"];
  return typeof id === "string" && id ? id : undefined;
}

function thinkingBlock(item: Record<string, unknown>): ContentBlock | undefined {
  const kind = item["anthropic_thinking"];
  const data = item["encrypted_content"];
  if (typeof data !== "string" || !data) return undefined;
  if (kind === "redacted_thinking") return { type: "redacted_thinking", data };
  if (kind !== "thinking") return undefined;
  const text = Array.isArray(item["summary"])
    ? item["summary"]
        .flatMap((part) =>
          isRecord(part) && typeof part["text"] === "string" ? [part["text"]] : [],
        )
        .join("")
    : "";
  return { type: "thinking", thinking: text, signature: data };
}

function contentBlocks(content: unknown): ContentBlock[] {
  if (typeof content === "string") {
    return content ? [{ type: "text", text: content }] : [];
  }
  if (!Array.isArray(content)) return [];
  return content.flatMap((part): ContentBlock[] => {
    if (typeof part === "string") return part ? [{ type: "text", text: part }] : [];
    if (!isRecord(part)) return [];
    const type = part["type"];
    if (type === "input_image" || type === "image") {
      const image = imageBlock(part["image_url"] ?? part["url"]);
      return image ? [image] : [];
    }
    if (type === "refusal" && typeof part["refusal"] === "string") {
      return [{ type: "text", text: part["refusal"] }];
    }
    return typeof part["text"] === "string" && part["text"]
      ? [{ type: "text", text: part["text"] }]
      : [];
  });
}

function imageBlock(value: unknown): ContentBlock | undefined {
  const url = isRecord(value) ? value["url"] : value;
  if (typeof url !== "string" || !url) return undefined;
  const data = /^data:([^;,]+);base64,(.*)$/s.exec(url);
  if (data) {
    return { type: "image", source: { type: "base64", media_type: data[1], data: data[2] } };
  }
  return { type: "image", source: { type: "url", url } };
}

function toolResultContent(output: unknown): string | ContentBlock[] {
  if (typeof output === "string") return output;
  if (Array.isArray(output)) {
    const blocks = contentBlocks(output);
    return blocks.length > 0 ? blocks : "";
  }
  return output === undefined || output === null ? "" : JSON.stringify(output);
}

function plainText(content: unknown): string {
  return contentBlocks(content)
    .flatMap((block) => (typeof block["text"] === "string" ? [block["text"]] : []))
    .join("\n");
}

async function postMessages(
  config: ResponsesClientConfig,
  body: ResponseItem,
  signal: AbortSignal | undefined,
  accept: string,
): Promise<Response> {
  const headers: Record<string, string> = {
    ...config.headers,
    "Content-Type": "application/json",
    Accept: accept,
    "anthropic-version": ANTHROPIC_VERSION,
  };
  if (config.apiKey) {
    headers["Authorization"] = `Bearer ${config.apiKey}`;
  }
  const response = await (config.fetch ?? globalThis.fetch)(getMessagesUrl(config), {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    signal,
  });
  if (!response.ok) {
    throw await readFlixaApiError(response);
  }
  return response;
}

/** One non-streaming Messages request. */
export async function createMessage(
  config: ResponsesClientConfig,
  request: ResponseRequest,
  options: { signal?: AbortSignal } = {},
): Promise<ResponseTurn> {
  const response = await postMessages(
    config,
    buildMessagesBody(request, false),
    options.signal,
    "application/json",
  );
  return turnFromMessage((await response.json()) as unknown);
}

/** Stream one Messages request, reporting text, thinking and tool calls as they arrive. */
export async function streamMessage(
  config: ResponsesClientConfig,
  request: ResponseRequest,
  callbacks: StreamCallbacks = {},
): Promise<ResponseTurn> {
  const response = await postMessages(
    config,
    buildMessagesBody(request, true),
    callbacks.signal,
    "text/event-stream",
  );
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("text/event-stream") || !response.body) {
    const turn = turnFromMessage((await response.json()) as unknown);
    if (turn.reasoning) callbacks.onReasoningDelta?.(turn.reasoning);
    if (turn.text) callbacks.onTextDelta?.(turn.text);
    return turn;
  }

  const blocks: ContentBlock[] = [];
  /** The partial JSON input of each tool use, by block index. */
  const partialInput = new Map<number, string>();
  let message: Record<string, unknown> = {};
  let usage: Record<string, unknown> = {};
  let stopReason: unknown;

  for await (const event of readServerSentEvents(response.body, callbacks.signal)) {
    switch (event["type"]) {
      case "message_start": {
        if (isRecord(event["message"])) {
          message = event["message"];
          if (isRecord(message["usage"])) usage = { ...message["usage"] };
        }
        break;
      }
      case "content_block_start": {
        const index = typeof event["index"] === "number" ? event["index"] : blocks.length;
        const block = isRecord(event["content_block"]) ? { ...event["content_block"] } : {};
        blocks[index] = block;
        if (block["type"] === "tool_use") {
          partialInput.set(index, "");
          callbacks.onToolCallDelta?.({
            callId: String(block["id"] ?? ""),
            name: String(block["name"] ?? ""),
            argumentsText: "",
          });
        }
        break;
      }
      case "content_block_delta": {
        const index = typeof event["index"] === "number" ? event["index"] : -1;
        const block = blocks[index];
        const delta = event["delta"];
        if (!block || !isRecord(delta)) break;
        if (delta["type"] === "text_delta" && typeof delta["text"] === "string") {
          block["text"] = `${String(block["text"] ?? "")}${delta["text"]}`;
          callbacks.onTextDelta?.(delta["text"]);
        } else if (delta["type"] === "thinking_delta" && typeof delta["thinking"] === "string") {
          block["thinking"] = `${String(block["thinking"] ?? "")}${delta["thinking"]}`;
          callbacks.onReasoningDelta?.(delta["thinking"]);
        } else if (delta["type"] === "signature_delta" && typeof delta["signature"] === "string") {
          block["signature"] = `${String(block["signature"] ?? "")}${delta["signature"]}`;
        } else if (
          delta["type"] === "input_json_delta" &&
          typeof delta["partial_json"] === "string"
        ) {
          const argumentsText = `${partialInput.get(index) ?? ""}${delta["partial_json"]}`;
          partialInput.set(index, argumentsText);
          callbacks.onToolCallDelta?.({
            callId: String(block["id"] ?? ""),
            name: String(block["name"] ?? ""),
            argumentsText,
          });
        }
        break;
      }
      case "content_block_stop": {
        const index = typeof event["index"] === "number" ? event["index"] : -1;
        const block = blocks[index];
        if (block?.["type"] === "tool_use" && partialInput.has(index)) {
          block["input"] = parseToolArguments(partialInput.get(index) || "{}");
        }
        break;
      }
      case "message_delta": {
        if (isRecord(event["delta"])) stopReason = event["delta"]["stop_reason"] ?? stopReason;
        if (isRecord(event["usage"])) usage = { ...usage, ...event["usage"] };
        break;
      }
      case "error":
        throw streamError(event["error"] ?? event);
      default:
        break;
    }
  }

  return turnFromMessage({
    ...message,
    content: blocks.filter(isRecord),
    stop_reason: stopReason ?? message["stop_reason"],
    usage,
  });
}

/** Claude's reply as Responses output items, with its text, thinking and tool calls. */
export function turnFromMessage(payload: unknown): ResponseTurn {
  const record = isRecord(payload) ? payload : {};
  const content = Array.isArray(record["content"]) ? record["content"].filter(isRecord) : [];
  const output: ResponseItem[] = [];
  const textParts: string[] = [];
  const reasoningParts: string[] = [];
  const toolCalls: FunctionCall[] = [];
  let text = "";

  const flushText = (): void => {
    if (!text) return;
    output.push({ type: "message", role: "assistant", content: text });
    textParts.push(text);
    text = "";
  };

  for (const block of content) {
    switch (block["type"]) {
      case "text":
        if (typeof block["text"] === "string") text += block["text"];
        break;
      case "thinking": {
        flushText();
        const thinking = typeof block["thinking"] === "string" ? block["thinking"] : "";
        if (thinking.trim()) reasoningParts.push(thinking.trim());
        output.push({
          type: "reasoning",
          anthropic_thinking: "thinking",
          summary: thinking ? [{ type: "summary_text", text: thinking }] : [],
          encrypted_content: typeof block["signature"] === "string" ? block["signature"] : "",
        });
        break;
      }
      case "redacted_thinking":
        flushText();
        output.push({
          type: "reasoning",
          anthropic_thinking: "redacted_thinking",
          summary: [],
          encrypted_content: typeof block["data"] === "string" ? block["data"] : "",
        });
        break;
      case "tool_use": {
        flushText();
        const callId =
          typeof block["id"] === "string" ? block["id"] : `call_${toolCalls.length + 1}`;
        const name = typeof block["name"] === "string" ? block["name"] : "";
        const input = isRecord(block["input"]) ? block["input"] : {};
        const argumentsText = JSON.stringify(input);
        output.push({ type: "function_call", call_id: callId, name, arguments: argumentsText });
        toolCalls.push({ callId, name, argumentsText, input });
        break;
      }
      default:
        break;
    }
  }
  flushText();

  return {
    id: typeof record["id"] === "string" ? record["id"] : undefined,
    status: record["stop_reason"] === "max_tokens" ? "incomplete" : "completed",
    output,
    text: textParts.join("\n\n").trim(),
    reasoning: reasoningParts.join("\n\n"),
    toolCalls,
    usage: usageOf(record["usage"]),
  };
}

/** Anthropic usage as Responses usage: input counts cached and cache-written tokens too. */
function usageOf(value: unknown): ResponseUsage | undefined {
  if (!isRecord(value)) return undefined;
  const count = (key: string): number => {
    const number = value[key];
    return typeof number === "number" && Number.isFinite(number) ? number : 0;
  };
  const input =
    count("input_tokens") + count("cache_read_input_tokens") + count("cache_creation_input_tokens");
  const output = count("output_tokens");
  return { input_tokens: input, output_tokens: output, total_tokens: input + output };
}

function streamError(value: unknown): FlixaApiError {
  const error = isRecord(value) ? value : { message: String(value) };
  return new FlixaApiError({
    status: typeof error["status"] === "number" ? error["status"] : 500,
    statusText: "Message stream error",
    payload: { error },
    rawText: JSON.stringify({ error }),
  });
}

/**
 * A Claude model's id as Anthropic names it (`anthropic/claude-sonnet-5.5` →
 * `claude-sonnet-5-5`), which Flixa accepts too. The AI SDK's Anthropic provider reads a
 * model's limits and options from this id, so clients that call Claude through it use it.
 */
export function getAnthropicModelId(model: string): string {
  return model.replace(/^anthropic\//, "").replaceAll(".", "-");
}
