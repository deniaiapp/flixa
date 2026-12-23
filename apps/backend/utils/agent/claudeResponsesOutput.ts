import type * as Beta from "@anthropic-ai/sdk/resources/beta/messages/messages";
import type * as Responses from "openai/resources/responses/responses";
import {
  customToolInput,
  encodeClaudeThinking,
  type ClaudeToolDeclaration,
  type ClaudeToolNames,
} from "./claudeResponsesRequest";
import type { ResponsesRequest } from "./types";

/**
 * Claude's reply (an Anthropic message, or its stream) as a Responses API response.
 *
 * Each content block becomes one output item or one part of one, in order, so the client
 * hands back a history that `toClaudeMessages` turns into the same blocks:
 *
 * - text blocks: the `output_text` parts of a message item (neighbouring blocks share one),
 * - thinking: a reasoning item, the block itself in `encrypted_content`,
 * - tool use: a `function_call` item, or a `custom_tool_call` for a custom tool, under the
 *   name and namespace the client declared.
 *
 * Item ids come from Claude's message id and the item's position, so a reply reads the same
 * streamed or not.
 */

type OutputItem = Responses.ResponseOutputItem;
type StreamEvent = Responses.ResponseStreamEvent;
type UnnumberedEvent = StreamEvent extends infer Event
  ? Event extends StreamEvent
    ? Omit<Event, "sequence_number">
    : never
  : never;

/** `output_text` is a field the OpenAI SDK adds, not one the API sends. */
export type ClaudeResponse = Omit<Responses.Response, "output_text">;

export interface ClaudeResponseContext {
  /** The validated request, whose settings the response reports back. */
  request: ResponsesRequest;
  toolNames: ClaudeToolNames;
  /** Unix seconds. */
  createdAt: number;
}

/** What a failed stream tells the client: never the upstream's own words. */
const STREAM_FAILED_MESSAGE = "The model's response was interrupted. Please try again.";

/**
 * How long a stream may stay silent before the client hears that the reply is still being
 * written. Claude Opus 5.6 and Claude Sonnet 5.6 send their thinking summary only once they
 * are done thinking and an empty `thinking_delta` about every second until then, while Codex
 * gives up on a stream after five minutes without an event.
 */
export const KEEP_ALIVE_INTERVAL_MS = 15_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

/**
 * Anthropic's usage as Responses usage. Anthropic counts cached and cache-written input
 * apart from `input_tokens`; Responses counts them inside it.
 */
export function toResponsesUsage(usage: unknown): Responses.ResponseUsage {
  const record = isRecord(usage) ? usage : {};
  const cached = count(record.cache_read_input_tokens);
  const cacheWrite = count(record.cache_creation_input_tokens);
  const input = count(record.input_tokens) + cached + cacheWrite;
  const output = count(record.output_tokens);
  const details = isRecord(record.output_tokens_details) ? record.output_tokens_details : {};
  return {
    input_tokens: input,
    input_tokens_details: { cached_tokens: cached, cache_write_tokens: cacheWrite },
    output_tokens: output,
    output_tokens_details: { reasoning_tokens: count(details.thinking_tokens) },
    total_tokens: input + output,
  };
}

function statusOf(stopReason: unknown): {
  status: "completed" | "incomplete";
  incomplete_details: Responses.Response.IncompleteDetails | null;
} {
  // `schema_enforcement_failed` (Claude Opus 5.6 and Claude Sonnet 5.6): the output never
  // matched the request's JSON schema and stops short like a cut one, so it is not to be
  // parsed. Responses has no reason of its own for it.
  if (
    stopReason === "max_tokens" ||
    stopReason === "model_context_window_exceeded" ||
    stopReason === "schema_enforcement_failed"
  ) {
    return { status: "incomplete", incomplete_details: { reason: "max_output_tokens" } };
  }
  if (stopReason === "refusal") {
    return { status: "incomplete", incomplete_details: { reason: "content_filter" } };
  }
  return { status: "completed", incomplete_details: null };
}

/** `msg_01Ab…` → `01Ab…`: the part of Claude's message id the response's ids are built on. */
function idStem(messageId: unknown): string {
  const id = typeof messageId === "string" ? messageId.replace(/^msg_/, "") : "";
  return id.replace(/[^a-zA-Z0-9_-]/g, "") || "claude";
}

function reasoningItem(
  id: string,
  block:
    | { type: "thinking"; thinking: string; signature: string }
    | { type: "redacted_thinking"; data: string },
): Responses.ResponseReasoningItem {
  return {
    id,
    type: "reasoning",
    summary:
      block.type === "thinking" && block.thinking
        ? [{ type: "summary_text", text: block.thinking }]
        : [],
    encrypted_content: encodeClaudeThinking(block),
  };
}

function toolCallItem(
  stem: string,
  outputIndex: number,
  callId: string,
  declaration: ClaudeToolDeclaration,
  input: { arguments: string; value: unknown },
  status: "in_progress" | "completed",
): Responses.ResponseFunctionToolCall | Responses.ResponseCustomToolCall {
  const namespace = declaration.namespace ? { namespace: declaration.namespace } : {};
  if (declaration.kind === "custom") {
    return {
      id: `ctc_${stem}_${outputIndex}`,
      type: "custom_tool_call",
      call_id: callId,
      name: declaration.name,
      ...namespace,
      input: customToolInput(input.value),
    };
  }
  return {
    id: `fc_${stem}_${outputIndex}`,
    type: "function_call",
    call_id: callId,
    name: declaration.name,
    ...namespace,
    arguments: input.arguments,
    status,
  };
}

function declarationOf(toolNames: ClaudeToolNames, claudeName: string): ClaudeToolDeclaration {
  return toolNames.get(claudeName) ?? { kind: "function", name: claudeName };
}

function parseJson(value: string): unknown {
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return undefined;
  }
}

function responseOf(
  context: ClaudeResponseContext,
  fields: {
    id: string;
    status: Responses.ResponseStatus;
    output: OutputItem[];
    incomplete_details?: Responses.Response.IncompleteDetails | null;
    error?: Responses.ResponseError | null;
    usage?: Responses.ResponseUsage;
  },
): ClaudeResponse {
  const { request } = context;
  const effort = request.reasoning?.effort ?? request.reasoning_effort;
  return {
    id: fields.id,
    object: "response",
    created_at: context.createdAt,
    status: fields.status,
    access_programs: null,
    error: fields.error ?? null,
    incomplete_details: fields.incomplete_details ?? null,
    instructions: request.instructions ?? null,
    max_output_tokens: request.max_output_tokens ?? request.max_tokens ?? null,
    metadata: (request.metadata ?? {}) as Responses.Response["metadata"],
    model: request.model,
    output: fields.output,
    parallel_tool_calls: request.parallel_tool_calls ?? true,
    previous_response_id: null,
    reasoning: {
      effort: (effort ?? null) as NonNullable<Responses.Response["reasoning"]>["effort"],
      summary: "auto",
    },
    temperature: null,
    text: (request.text ?? { format: { type: "text" } }) as Responses.Response["text"],
    tool_choice: request.tool_choice === "none" ? "none" : "auto",
    tools: (request.tools ?? []) as unknown as Responses.Response["tools"],
    top_p: null,
    truncation: "disabled",
    ...(fields.usage ? { usage: fields.usage } : {}),
  };
}

/** A complete (non-streamed) Anthropic message as a Responses response. */
export function claudeMessageToResponse(
  message: unknown,
  context: ClaudeResponseContext,
): ClaudeResponse {
  const record = isRecord(message) ? message : {};
  const stem = idStem(record.id);
  const output: OutputItem[] = [];
  let openMessage: Responses.ResponseOutputMessage | null = null;

  for (const block of Array.isArray(record.content) ? record.content : []) {
    if (!isRecord(block)) continue;
    if (block.type === "text") {
      if (typeof block.text !== "string") continue;
      if (!openMessage) {
        openMessage = {
          id: `msg_${stem}_${output.length}`,
          type: "message",
          role: "assistant",
          status: "completed",
          content: [],
        };
        output.push(openMessage);
      }
      openMessage.content.push({ type: "output_text", text: block.text, annotations: [] });
      continue;
    }
    if (block.type === "thinking" && typeof block.signature === "string") {
      openMessage = null;
      output.push(
        reasoningItem(`rs_${stem}_${output.length}`, {
          type: "thinking",
          thinking: typeof block.thinking === "string" ? block.thinking : "",
          signature: block.signature,
        }),
      );
    } else if (block.type === "redacted_thinking" && typeof block.data === "string") {
      openMessage = null;
      output.push(
        reasoningItem(`rs_${stem}_${output.length}`, {
          type: "redacted_thinking",
          data: block.data,
        }),
      );
    } else if (
      block.type === "tool_use" &&
      typeof block.id === "string" &&
      typeof block.name === "string"
    ) {
      openMessage = null;
      output.push(
        toolCallItem(
          stem,
          output.length,
          block.id,
          declarationOf(context.toolNames, block.name),
          { arguments: JSON.stringify(block.input ?? {}), value: block.input },
          "completed",
        ),
      );
    }
  }

  return responseOf(context, {
    id: `resp_${stem}`,
    output,
    usage: toResponsesUsage(record.usage),
    ...statusOf(record.stop_reason),
  });
}

type OpenBlock =
  | { kind: "text"; outputIndex: number; contentIndex: number; text: string }
  | {
      kind: "thinking";
      outputIndex: number;
      id: string;
      thinking: string;
      signature: string;
      summaryOpen: boolean;
    }
  | { kind: "redacted_thinking"; outputIndex: number; id: string; data: string }
  | {
      kind: "tool";
      outputIndex: number;
      callId: string;
      declaration: ClaudeToolDeclaration;
      json: string;
      startInput: unknown;
    };

/**
 * Turns the events of an Anthropic message stream into Responses stream events, one call
 * of `push` per event, then `end` when the upstream closes.
 */
export class ClaudeResponseStream {
  /** Anthropic's usage so far, in Anthropic's own shape (what the request is metered on). */
  usage: Record<string, unknown> = {};

  private sequence = 0;
  private stem = "claude";
  private responseId = "resp_claude";
  private started = false;
  private finished = false;
  private stopReason: unknown = null;
  private readonly output: OutputItem[] = [];
  private readonly blocks = new Map<number, OpenBlock>();
  private openMessage: Responses.ResponseOutputMessage | null = null;
  private lastEventAt: number;

  constructor(
    private readonly context: ClaudeResponseContext,
    private readonly now: () => number = Date.now,
  ) {
    this.lastEventAt = now();
  }

  push(event: unknown): StreamEvent[] {
    if (!isRecord(event) || this.finished) return [];
    const out: StreamEvent[] = [];
    const emit = (unnumbered: UnnumberedEvent): void => {
      out.push({ ...unnumbered, sequence_number: this.sequence++ } as StreamEvent);
    };

    switch (event.type) {
      case "message_start": {
        const message = isRecord(event.message) ? event.message : {};
        this.stem = idStem(message.id);
        this.responseId = `resp_${this.stem}`;
        if (isRecord(message.usage)) this.usage = { ...message.usage };
        this.start(emit);
        break;
      }
      case "content_block_start":
        this.start(emit);
        this.startBlock(event, emit);
        break;
      case "content_block_delta":
        this.deltaBlock(event, emit);
        break;
      case "content_block_stop":
        if (typeof event.index === "number") this.stopBlock(event.index, emit);
        break;
      case "message_delta":
        if (isRecord(event.delta) && event.delta.stop_reason != null) {
          this.stopReason = event.delta.stop_reason;
        }
        if (isRecord(event.usage)) this.usage = { ...this.usage, ...event.usage };
        break;
      case "message_stop":
        this.start(emit);
        this.finish(emit);
        break;
      case "error":
        this.start(emit);
        this.fail(emit);
        break;
      default:
        break;
    }
    this.keepAlive(out.length > 0, emit);
    return out;
  }

  /**
   * Repeats `response.in_progress` when upstream events (an empty thinking delta, a ping) have
   * given the client nothing for a while. It has to be an event: a client that parses the
   * stream, such as Codex, does not see an SSE comment and lets its idle timer run on.
   */
  private keepAlive(sent: boolean, emit: (event: UnnumberedEvent) => void): void {
    const now = this.now();
    if (!sent) {
      if (!this.started || now - this.lastEventAt < KEEP_ALIVE_INTERVAL_MS) return;
      const response = this.response("in_progress");
      emit({ type: "response.in_progress", response: response as Responses.Response });
    }
    this.lastEventAt = now;
  }

  /** The upstream closed: a stream that never reached its end is reported as failed. */
  end(): StreamEvent[] {
    if (this.finished) return [];
    const out: StreamEvent[] = [];
    const emit = (unnumbered: UnnumberedEvent): void => {
      out.push({ ...unnumbered, sequence_number: this.sequence++ } as StreamEvent);
    };
    this.start(emit);
    this.fail(emit);
    return out;
  }

  private start(emit: (event: UnnumberedEvent) => void): void {
    if (this.started) return;
    this.started = true;
    const response = this.response("in_progress");
    emit({ type: "response.created", response: response as Responses.Response });
    emit({ type: "response.in_progress", response: response as Responses.Response });
  }

  private response(status: Responses.ResponseStatus): ClaudeResponse {
    const done = status === "completed" || status === "incomplete";
    return responseOf(this.context, {
      id: this.responseId,
      status,
      output: [...this.output],
      ...(done ? { usage: toResponsesUsage(this.usage) } : {}),
      ...(done ? statusOf(this.stopReason) : {}),
      ...(status === "failed"
        ? { error: { code: "server_error", message: STREAM_FAILED_MESSAGE } }
        : {}),
    });
  }

  private closeMessage(emit: (event: UnnumberedEvent) => void): void {
    const item = this.openMessage;
    if (!item) return;
    this.openMessage = null;
    item.status = "completed";
    emit({
      type: "response.output_item.done",
      output_index: this.output.indexOf(item),
      item,
    });
  }

  private startBlock(event: Record<string, unknown>, emit: (event: UnnumberedEvent) => void): void {
    const index = typeof event.index === "number" ? event.index : -1;
    const block = isRecord(event.content_block) ? event.content_block : {};

    if (block.type === "text") {
      if (!this.openMessage) {
        this.openMessage = {
          id: `msg_${this.stem}_${this.output.length}`,
          type: "message",
          role: "assistant",
          status: "in_progress",
          content: [],
        };
        this.output.push(this.openMessage);
        emit({
          type: "response.output_item.added",
          output_index: this.output.length - 1,
          item: { ...this.openMessage, content: [] },
        });
      }
      const open: OpenBlock = {
        kind: "text",
        outputIndex: this.output.indexOf(this.openMessage),
        contentIndex: this.openMessage.content.length,
        text: typeof block.text === "string" ? block.text : "",
      };
      // Reserved now, so a later block of the same message takes the next index.
      this.openMessage.content.push({ type: "output_text", text: open.text, annotations: [] });
      this.blocks.set(index, open);
      emit({
        type: "response.content_part.added",
        item_id: this.openMessage.id,
        output_index: open.outputIndex,
        content_index: open.contentIndex,
        part: { type: "output_text", text: "", annotations: [] },
      });
      if (open.text) this.textDelta(open, open.text, emit, false);
      return;
    }

    if (
      block.type !== "thinking" &&
      block.type !== "redacted_thinking" &&
      block.type !== "tool_use"
    )
      return;
    this.closeMessage(emit);
    const outputIndex = this.output.length;

    if (block.type === "tool_use") {
      const open: OpenBlock = {
        kind: "tool",
        outputIndex,
        callId: typeof block.id === "string" ? block.id : `call_${this.stem}_${outputIndex}`,
        declaration: declarationOf(
          this.context.toolNames,
          typeof block.name === "string" ? block.name : "",
        ),
        json: "",
        startInput: block.input,
      };
      const item = toolCallItem(
        this.stem,
        outputIndex,
        open.callId,
        open.declaration,
        { arguments: "", value: undefined },
        "in_progress",
      );
      this.blocks.set(index, open);
      this.output.push(item);
      emit({ type: "response.output_item.added", output_index: outputIndex, item });
      return;
    }

    const id = `rs_${this.stem}_${outputIndex}`;
    const open: OpenBlock =
      block.type === "thinking"
        ? {
            kind: "thinking",
            outputIndex,
            id,
            thinking: "",
            signature: typeof block.signature === "string" ? block.signature : "",
            summaryOpen: false,
          }
        : {
            kind: "redacted_thinking",
            outputIndex,
            id,
            data: typeof block.data === "string" ? block.data : "",
          };
    const item: Responses.ResponseReasoningItem = { id, type: "reasoning", summary: [] };
    this.blocks.set(index, open);
    this.output.push(item);
    emit({ type: "response.output_item.added", output_index: outputIndex, item });
    if (open.kind === "thinking" && typeof block.thinking === "string" && block.thinking) {
      this.thinkingDelta(open, block.thinking, emit);
    }
  }

  private textDelta(
    open: Extract<OpenBlock, { kind: "text" }>,
    delta: string,
    emit: (event: UnnumberedEvent) => void,
    accumulate = true,
  ): void {
    if (accumulate) open.text += delta;
    emit({
      type: "response.output_text.delta",
      item_id: this.itemId(open.outputIndex),
      output_index: open.outputIndex,
      content_index: open.contentIndex,
      delta,
      logprobs: [],
    });
  }

  private thinkingDelta(
    open: Extract<OpenBlock, { kind: "thinking" }>,
    delta: string,
    emit: (event: UnnumberedEvent) => void,
  ): void {
    if (!open.summaryOpen) {
      open.summaryOpen = true;
      emit({
        type: "response.reasoning_summary_part.added",
        item_id: open.id,
        output_index: open.outputIndex,
        summary_index: 0,
        part: { type: "summary_text", text: "" },
      });
    }
    open.thinking += delta;
    emit({
      type: "response.reasoning_summary_text.delta",
      item_id: open.id,
      output_index: open.outputIndex,
      summary_index: 0,
      delta,
    });
  }

  private itemId(outputIndex: number): string {
    const item = this.output[outputIndex];
    return item && "id" in item && typeof item.id === "string" ? item.id : "";
  }

  private deltaBlock(event: Record<string, unknown>, emit: (event: UnnumberedEvent) => void): void {
    const open = typeof event.index === "number" ? this.blocks.get(event.index) : undefined;
    const delta = event.delta;
    if (!open || !isRecord(delta)) return;

    if (delta.type === "text_delta" && open.kind === "text" && typeof delta.text === "string") {
      if (delta.text) this.textDelta(open, delta.text, emit);
    } else if (
      delta.type === "thinking_delta" &&
      open.kind === "thinking" &&
      typeof delta.thinking === "string"
    ) {
      if (delta.thinking) this.thinkingDelta(open, delta.thinking, emit);
    } else if (
      delta.type === "signature_delta" &&
      open.kind === "thinking" &&
      typeof delta.signature === "string"
    ) {
      open.signature += delta.signature;
    } else if (
      delta.type === "input_json_delta" &&
      open.kind === "tool" &&
      typeof delta.partial_json === "string" &&
      delta.partial_json
    ) {
      open.json += delta.partial_json;
      // A custom tool's input is one string inside this JSON: it is sent whole, at the end.
      if (open.declaration.kind === "function") {
        emit({
          type: "response.function_call_arguments.delta",
          item_id: this.itemId(open.outputIndex),
          output_index: open.outputIndex,
          delta: delta.partial_json,
        });
      }
    }
  }

  private stopBlock(index: number, emit: (event: UnnumberedEvent) => void): void {
    const open = this.blocks.get(index);
    if (!open) return;
    this.blocks.delete(index);

    if (open.kind === "text") {
      const item = this.output[open.outputIndex] as Responses.ResponseOutputMessage;
      const part: Responses.ResponseOutputText = {
        type: "output_text",
        text: open.text,
        annotations: [],
      };
      item.content[open.contentIndex] = part;
      emit({
        type: "response.output_text.done",
        item_id: item.id,
        output_index: open.outputIndex,
        content_index: open.contentIndex,
        text: open.text,
        logprobs: [],
      });
      emit({
        type: "response.content_part.done",
        item_id: item.id,
        output_index: open.outputIndex,
        content_index: open.contentIndex,
        part,
      });
      return;
    }

    if (open.kind === "tool") {
      const json = open.json || JSON.stringify(open.startInput ?? {});
      const item = toolCallItem(
        this.stem,
        open.outputIndex,
        open.callId,
        open.declaration,
        { arguments: json, value: parseJson(json) },
        "completed",
      );
      this.output[open.outputIndex] = item;
      if (item.type === "custom_tool_call") {
        emit({
          type: "response.custom_tool_call_input.done",
          item_id: item.id ?? "",
          output_index: open.outputIndex,
          input: item.input,
        });
      } else {
        emit({
          type: "response.function_call_arguments.done",
          item_id: item.id ?? "",
          output_index: open.outputIndex,
          arguments: item.arguments,
        });
      }
      emit({ type: "response.output_item.done", output_index: open.outputIndex, item });
      return;
    }

    if (open.kind === "thinking" && open.summaryOpen) {
      emit({
        type: "response.reasoning_summary_text.done",
        item_id: open.id,
        output_index: open.outputIndex,
        summary_index: 0,
        text: open.thinking,
      });
      emit({
        type: "response.reasoning_summary_part.done",
        item_id: open.id,
        output_index: open.outputIndex,
        summary_index: 0,
        part: { type: "summary_text", text: open.thinking },
      });
    }
    // Without its signature (a stream cut short) Claude would refuse the block later.
    const complete = open.kind === "thinking" ? open.signature : open.data;
    const item: Responses.ResponseReasoningItem = complete
      ? reasoningItem(
          open.id,
          open.kind === "thinking"
            ? { type: "thinking", thinking: open.thinking, signature: open.signature }
            : { type: "redacted_thinking", data: open.data },
        )
      : {
          id: open.id,
          type: "reasoning",
          summary:
            open.kind === "thinking" && open.thinking
              ? [{ type: "summary_text", text: open.thinking }]
              : [],
        };
    this.output[open.outputIndex] = item;
    emit({ type: "response.output_item.done", output_index: open.outputIndex, item });
  }

  /** Close whatever is still open, in block order. */
  private closeAll(emit: (event: UnnumberedEvent) => void): void {
    for (const index of [...this.blocks.keys()].sort((left, right) => left - right)) {
      this.stopBlock(index, emit);
    }
    this.closeMessage(emit);
  }

  private finish(emit: (event: UnnumberedEvent) => void): void {
    this.closeAll(emit);
    this.finished = true;
    const response = this.response(statusOf(this.stopReason).status) as Responses.Response;
    if (response.status === "incomplete") {
      emit({ type: "response.incomplete", response });
    } else {
      emit({ type: "response.completed", response });
    }
  }

  private fail(emit: (event: UnnumberedEvent) => void): void {
    this.closeAll(emit);
    this.finished = true;
    emit({ type: "response.failed", response: this.response("failed") as Responses.Response });
  }
}

/** One Responses stream event as a server-sent event. */
export function responsesSseFrame(event: Responses.ResponseStreamEvent): string {
  return `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
}
