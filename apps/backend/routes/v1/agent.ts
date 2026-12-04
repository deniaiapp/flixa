import { Hono } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import OpenAI from "openai";
import type Anthropic from "@anthropic-ai/sdk";
import {
  validateAgentRequest,
  validateResponsesRequest,
  validateResponsesCompactRequest,
} from "../../middleware/validateRequest";
import { validateAnthropicRequest } from "../../middleware/validateAnthropicRequest";
import { validateAgentAuth, type AgentAuthContext } from "../../middleware/validateAgentAuth";
import { finalizeUsage, releaseReservedUsage } from "../../utils/agent/usageAccounting";
import {
  type AgentRequest,
  type ResponsesRequest,
  type ResponsesCompactRequest,
  applyAutomaticPromptCaching,
  type ClientResult,
  getClient,
  getDeniApiBaseUrl,
  isAnthropicModel,
  resolveAvailableModelId,
  convertMessagesToResponsesInput,
  flattenResponsesInputItems,
  normalizeResponsesInputItems,
  applyResponsesBestPractices,
  assertNoReservedCollaborationToolsInUpstreamBody,
  rewriteCollaborationNamesInChatPayload,
  rewriteCollaborationNamesInResponsesPayload,
  rewriteCollaborationNamesInSseEventBlock,
  sanitizeReservedCollaborationInResponsesRequest,
  toDeniResponsesRequest,
} from "../../utils/agent";
import { createUpstreamTimeout, type UpstreamTimeout } from "../../utils/agent/upstream";
import {
  isClaudeReasoningItem,
  toClaudeMessagesRequest,
} from "../../utils/agent/claudeResponsesRequest";
import {
  ClaudeResponseStream,
  claudeMessageToResponse,
  responsesSseFrame,
  type ClaudeResponseContext,
} from "../../utils/agent/claudeResponsesOutput";
import {
  logUpstreamError,
  publicErrorMessage,
  publicUpstreamErrorResponse,
} from "../../utils/agent/publicError";

const router = new Hono<{
  Variables: {
    validatedBody: AgentRequest | ResponsesRequest;
    agentAuth: AgentAuthContext;
  };
}>();

/**
 * GET /v1/agent
 *
 * Provider base URL compatibility probe. Hono dispatches HEAD requests to the
 * matching GET handler, so this also covers HEAD /v1/agent.
 */
router.get("/agent", (c) => {
  return c.json({ object: "agent", status: "ok" }, 200);
});

// Resolved once at startup so the hot path can skip all debug work
// (summaries, extra SSE JSON.parse passes) with a single boolean check.
const AGENT_DEBUG_LOGS_ENABLED = (() => {
  const value = process.env.FLIXA_AGENT_DEBUG_LOGS?.toLowerCase();
  return value === "1" || value === "true" || value === "yes";
})();

/**
 * Debug log with optionally-lazy payload: pass a thunk for payloads that are
 * expensive to build (message/tool summaries) so they are only computed when
 * debug logging is actually enabled.
 */
function agentDebugLog(
  event: string,
  data: Record<string, unknown> | (() => Record<string, unknown>),
): void {
  if (!AGENT_DEBUG_LOGS_ENABLED) {
    return;
  }

  const payload = typeof data === "function" ? data() : data;
  console.log(
    `[AgentDebug] ${event} ${JSON.stringify({
      ts: new Date().toISOString(),
      ...payload,
    })}`,
  );
}

function getNumericValue(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function mergeUsageSnapshot(
  current: Record<string, number>,
  usage: unknown,
): Record<string, number> {
  if (!usage || typeof usage !== "object") {
    return current;
  }

  const next = { ...current };
  for (const [key, value] of Object.entries(usage as Record<string, unknown>)) {
    const numericValue = getNumericValue(value);
    if (numericValue !== null) {
      next[key] = numericValue;
      continue;
    }

    // Flatten OpenAI-style `prompt_tokens_details.cached_tokens` so the
    // cache-read breakdown survives into the snapshot for weighted metering.
    if (
      (key === "prompt_tokens_details" ||
        key === "promptTokensDetails" ||
        key === "input_tokens_details" ||
        key === "inputTokensDetails") &&
      value &&
      typeof value === "object" &&
      !Array.isArray(value)
    ) {
      const details = value as Record<string, unknown>;
      const cachedTokens =
        getNumericValue(details.cached_tokens) ?? getNumericValue(details.cachedTokens);
      if (cachedTokens !== null) {
        next.cached_tokens = cachedTokens;
      }
    }
  }

  return next;
}

function getContentSummary(content: unknown): Record<string, unknown> {
  if (typeof content === "string") {
    return { kind: "string", length: content.length };
  }

  if (Array.isArray(content)) {
    return {
      kind: "array",
      blocks: content.map((block) => {
        if (!block || typeof block !== "object" || Array.isArray(block)) {
          return { type: typeof block };
        }

        const record = block as Record<string, unknown>;
        return {
          type: record.type,
          textLength: typeof record.text === "string" ? record.text.length : undefined,
        };
      }),
    };
  }

  if (content === null) {
    return { kind: "null" };
  }

  return { kind: typeof content };
}

function summarizeChatMessage(message: unknown): Record<string, unknown> {
  if (!message || typeof message !== "object" || Array.isArray(message)) {
    return { type: typeof message };
  }

  const record = message as Record<string, unknown>;
  const toolCalls = Array.isArray(record.tool_calls)
    ? record.tool_calls
    : Array.isArray(record.toolCalls)
      ? record.toolCalls
      : undefined;

  return {
    role: record.role,
    content: record.content !== undefined ? getContentSummary(record.content) : undefined,
    tool_call_id: typeof record.tool_call_id === "string" ? record.tool_call_id : undefined,
    toolCalls: toolCalls?.map((toolCall) => {
      if (!toolCall || typeof toolCall !== "object" || Array.isArray(toolCall)) {
        return { type: typeof toolCall };
      }

      const toolCallRecord = toolCall as Record<string, unknown>;
      const fn =
        toolCallRecord.function &&
        typeof toolCallRecord.function === "object" &&
        !Array.isArray(toolCallRecord.function)
          ? (toolCallRecord.function as Record<string, unknown>)
          : {};

      return {
        id: toolCallRecord.id,
        type: toolCallRecord.type,
        name: fn.name,
        argumentsLength: typeof fn.arguments === "string" ? fn.arguments.length : undefined,
      };
    }),
  };
}

function summarizeChatMessages(messages: unknown[]): Record<string, unknown> {
  return {
    count: messages.length,
    tail: messages.slice(-8).map(summarizeChatMessage),
  };
}

function summarizeTools(tools: unknown): unknown {
  if (!Array.isArray(tools)) {
    return undefined;
  }

  return tools.map((tool) => {
    if (!tool || typeof tool !== "object" || Array.isArray(tool)) {
      return { type: typeof tool };
    }

    const record = tool as Record<string, unknown>;
    const fn =
      record.function && typeof record.function === "object" && !Array.isArray(record.function)
        ? (record.function as Record<string, unknown>)
        : {};

    return {
      type: record.type,
      name: record.name ?? fn.name,
    };
  });
}

function summarizeToolChoice(toolChoice: unknown): unknown {
  if (!toolChoice || typeof toolChoice !== "object") {
    return toolChoice;
  }

  const record = toolChoice as Record<string, unknown>;
  const fn =
    record.function && typeof record.function === "object" && !Array.isArray(record.function)
      ? (record.function as Record<string, unknown>)
      : {};

  return {
    type: record.type,
    name: record.name ?? fn.name,
  };
}

function collectAnthropicUsageFromSseEvent(
  eventBlock: string,
  usageSnapshot: Record<string, number>,
  auth: AgentAuthContext,
): Record<string, number> {
  const payload = eventBlock
    .split(/\r?\n/)
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trimStart())
    .join("\n");

  if (!payload || payload === "[DONE]") {
    return usageSnapshot;
  }

  try {
    const event = JSON.parse(payload) as {
      type?: string;
      message?: { usage?: unknown };
      usage?: unknown;
      delta?: { usage?: unknown };
    };

    auth.usageEstimate?.observe(event);

    if (event.type === "message_start" && event.message?.usage) {
      return mergeUsageSnapshot(usageSnapshot, event.message.usage);
    }

    if (event.usage) {
      return mergeUsageSnapshot(usageSnapshot, event.usage);
    }

    if (event.delta?.usage) {
      return mergeUsageSnapshot(usageSnapshot, event.delta.usage);
    }
  } catch {
    return usageSnapshot;
  }

  return usageSnapshot;
}

type ResponsesClientResult = Extract<ClientResult, { type: "deni" }>;

function getResponsesBaseUrl(): string {
  return `${getDeniApiBaseUrl()}/responses`;
}

function getResponsesHeaders(clientResult: ResponsesClientResult): Record<string, string> {
  return {
    "Content-Type": "application/json",
    Authorization: `Bearer ${clientResult.client.apiKey ?? ""}`,
  };
}

/** The client's `anthropic-*` headers (beta flags, version), for Deni AI API's /messages. */
function forwardedAnthropicHeaders(requestHeaders: Headers): Record<string, string> {
  const headers: Record<string, string> = {
    "anthropic-version": requestHeaders.get("anthropic-version") || "2023-06-01",
  };
  for (const [key, value] of requestHeaders.entries()) {
    const normalizedKey = key.toLowerCase();
    if (normalizedKey.startsWith("anthropic-") && normalizedKey !== "anthropic-version") {
      headers[normalizedKey] = value;
    }
  }
  return headers;
}

function normalizeResponsesTools(tools: ResponsesRequest["tools"]): unknown[] | undefined {
  if (!tools || tools.length === 0) {
    return undefined;
  }

  return tools.map((tool) => {
    if (!tool || typeof tool !== "object") {
      return tool;
    }

    const toolRecord = tool as unknown as Record<string, unknown>;
    if (toolRecord.type !== "function") {
      return tool;
    }

    if (typeof toolRecord.name === "string") {
      return {
        type: "function",
        name: toolRecord.name,
        description:
          typeof toolRecord.description === "string" ? toolRecord.description : undefined,
        parameters:
          toolRecord.parameters &&
          typeof toolRecord.parameters === "object" &&
          !Array.isArray(toolRecord.parameters)
            ? toolRecord.parameters
            : undefined,
        strict: typeof toolRecord.strict === "boolean" ? toolRecord.strict : undefined,
      };
    }

    const functionRecord =
      toolRecord.function &&
      typeof toolRecord.function === "object" &&
      !Array.isArray(toolRecord.function)
        ? (toolRecord.function as Record<string, unknown>)
        : null;

    if (!functionRecord || typeof functionRecord.name !== "string") {
      return tool;
    }

    return {
      type: "function",
      name: functionRecord.name,
      description:
        typeof functionRecord.description === "string" ? functionRecord.description : undefined,
      parameters:
        functionRecord.parameters &&
        typeof functionRecord.parameters === "object" &&
        !Array.isArray(functionRecord.parameters)
          ? functionRecord.parameters
          : undefined,
      strict: typeof functionRecord.strict === "boolean" ? functionRecord.strict : undefined,
    };
  });
}

function normalizeResponsesToolChoice(
  toolChoice: ResponsesRequest["tool_choice"],
  hasToolOutput = false,
): unknown {
  if (hasToolOutput && toolChoice !== undefined && toolChoice !== "none") {
    return "auto";
  }

  if (
    toolChoice === undefined ||
    toolChoice === "none" ||
    toolChoice === "auto" ||
    toolChoice === "required"
  ) {
    return toolChoice;
  }

  if (!toolChoice || typeof toolChoice !== "object") {
    return toolChoice;
  }

  const toolChoiceRecord = toolChoice as unknown as Record<string, unknown>;
  if (toolChoiceRecord.type === "function" && typeof toolChoiceRecord.name === "string") {
    return {
      type: "function",
      name: toolChoiceRecord.name,
    };
  }

  const functionRecord =
    toolChoiceRecord.function &&
    typeof toolChoiceRecord.function === "object" &&
    !Array.isArray(toolChoiceRecord.function)
      ? (toolChoiceRecord.function as Record<string, unknown>)
      : null;

  if (
    toolChoiceRecord.type === "function" &&
    functionRecord &&
    typeof functionRecord.name === "string"
  ) {
    return {
      type: "function",
      name: functionRecord.name,
    };
  }

  return toolChoice;
}

function normalizeOpenAIChatToolChoice(
  toolChoice: AgentRequest["tool_choice"],
  hasToolResult: boolean,
): AgentRequest["tool_choice"] | undefined {
  if (hasToolResult && toolChoice !== undefined && toolChoice !== "none") {
    return "auto";
  }

  return toolChoice;
}

function hasChatToolResult(messages: AgentRequest["messages"]): boolean {
  return messages[messages.length - 1]?.role === "tool";
}

function hasResponsesToolOutput(input: unknown): boolean {
  if (!Array.isArray(input)) {
    return false;
  }

  const lastInput = input[input.length - 1];
  if (!lastInput || typeof lastInput !== "object" || Array.isArray(lastInput)) {
    return false;
  }

  const record = lastInput as Record<string, unknown>;
  return record.type === "function_call_output" || record.role === "tool";
}

function hasAnthropicToolResult(
  messages: Anthropic.Messages.MessageCreateParams["messages"],
): boolean {
  const lastMessage = messages[messages.length - 1];
  if (lastMessage?.role !== "user" || !Array.isArray(lastMessage.content)) {
    return false;
  }

  return lastMessage.content.some((block) => block.type === "tool_result");
}

function normalizeAnthropicToolChoiceAfterToolResult(
  body: Anthropic.Messages.MessageCreateParams,
): Anthropic.Messages.MessageCreateParams["tool_choice"] {
  const toolChoice = body.tool_choice;
  if (
    !hasAnthropicToolResult(body.messages) ||
    toolChoice === undefined ||
    toolChoice.type === "none" ||
    toolChoice.type === "auto"
  ) {
    return toolChoice;
  }

  return { type: "auto" };
}

function hasChatToolTranscript(input: unknown[]): boolean {
  return input.some((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      return false;
    }

    const record = item as Record<string, unknown>;
    return record.role === "tool" || Array.isArray(record.tool_calls);
  });
}

function normalizeResponsesInput(body: ResponsesRequest): unknown {
  if (body.input !== undefined) {
    const input = normalizeResponsesInputItems(body.input);
    if (Array.isArray(input) && hasChatToolTranscript(input)) {
      return convertMessagesToResponsesInput(input as AgentRequest["messages"]);
    }

    return input;
  }

  if (body.messages !== undefined) {
    return convertMessagesToResponsesInput(body.messages);
  }

  return undefined;
}

function normalizeResponsesRequest(body: ResponsesRequest): Record<string, unknown> {
  const normalizedInput = normalizeResponsesInput(body);
  const normalized: Record<string, unknown> = {
    model: body.model,
    input: normalizedInput,
  };

  if (body.instructions !== undefined) {
    normalized.instructions = body.instructions;
  }

  if (body.previous_response_id !== undefined) {
    normalized.previous_response_id = body.previous_response_id;
  }

  if (body.stream !== undefined) {
    normalized.stream = body.stream;
  }

  // Codex uses these standard Responses fields to keep large histories
  // within the selected model's context window and to control prompt cache
  // behavior. Preserve them instead of silently dropping them at the proxy.
  if (body.truncation !== undefined) {
    normalized.truncation = body.truncation;
  }

  if (body.service_tier !== undefined) {
    normalized.service_tier = body.service_tier;
  }
  if (body.prompt_cache_key !== undefined) {
    normalized.prompt_cache_key = body.prompt_cache_key;
  }
  if (body.prompt_cache_retention !== undefined) {
    normalized.prompt_cache_retention = body.prompt_cache_retention;
  }

  if (body.temperature !== undefined) {
    normalized.temperature = body.temperature;
  }

  if (body.top_p !== undefined) {
    normalized.top_p = body.top_p;
  }

  const maxOutputTokens = body.max_output_tokens ?? body.max_tokens;
  if (maxOutputTokens !== undefined) {
    normalized.max_output_tokens = maxOutputTokens;
  }

  const reasoning =
    body.reasoning ?? (body.reasoning_effort ? { effort: body.reasoning_effort } : undefined);
  if (reasoning !== undefined) {
    normalized.reasoning = reasoning;
  }

  if (body.tools !== undefined) {
    normalized.tools = normalizeResponsesTools(body.tools);
  }

  if (body.tool_choice !== undefined) {
    normalized.tool_choice = normalizeResponsesToolChoice(
      body.tool_choice,
      hasResponsesToolOutput(normalizedInput),
    );
  }

  if (body.text !== undefined) {
    normalized.text = body.text;
  }

  if (body.store !== undefined) {
    normalized.store = body.store;
  }

  if (body.include !== undefined) {
    normalized.include = body.include;
  }

  if (body.parallel_tool_calls !== undefined) {
    normalized.parallel_tool_calls = body.parallel_tool_calls;
  }

  if (body.metadata !== undefined) {
    normalized.metadata = body.metadata;
  }

  // null = explicitly disable; undefined = apply provider defaults.
  if (body.context_management !== undefined) {
    normalized.context_management = body.context_management;
  }

  const withBestPractices = applyResponsesBestPractices(normalized);
  sanitizeReservedCollaborationInResponsesRequest(withBestPractices, body.model);
  return withBestPractices;
}

function normalizeCompactRequest(body: ResponsesCompactRequest): Record<string, unknown> {
  const input =
    body.input !== undefined
      ? (() => {
          const normalizedInput = normalizeResponsesInputItems(body.input);
          return Array.isArray(normalizedInput) && hasChatToolTranscript(normalizedInput)
            ? convertMessagesToResponsesInput(normalizedInput as AgentRequest["messages"])
            : normalizedInput;
        })()
      : body.messages !== undefined
        ? convertMessagesToResponsesInput(body.messages)
        : undefined;

  const normalized: Record<string, unknown> = {
    model: body.model,
  };

  if (input !== undefined) {
    normalized.input = input;
  }
  if (body.instructions !== undefined) {
    normalized.instructions = body.instructions;
  }
  if (body.previous_response_id !== undefined) {
    normalized.previous_response_id = body.previous_response_id;
  }

  sanitizeReservedCollaborationInResponsesRequest(normalized, body.model);
  return normalized;
}

/** The input without Claude's thinking, which the other models' upstream refuses. */
function withoutClaudeReasoning(input: unknown): unknown {
  return Array.isArray(input) ? input.filter((item) => !isClaudeReasoningItem(item)) : input;
}

/** The input of a Responses request as a flat list of items, for a Claude model. */
function claudeResponsesInput(body: ResponsesRequest): unknown[] {
  if (body.input === undefined) {
    return body.messages ? convertMessagesToResponsesInput(body.messages) : [];
  }
  if (typeof body.input === "string") {
    return [{ type: "message", role: "user", content: body.input }];
  }
  const input = flattenResponsesInputItems(body.input) as unknown[];
  return hasChatToolTranscript(input)
    ? convertMessagesToResponsesInput(input as AgentRequest["messages"])
    : input;
}

/** The JSON of one server-sent event block, or undefined when it carries none. */
function parseSseEventBlock(eventBlock: string): unknown {
  const payload = eventBlock
    .split(/\r?\n/)
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trimStart())
    .join("\n");
  if (!payload || payload === "[DONE]") return undefined;
  try {
    return JSON.parse(payload) as unknown;
  } catch {
    return undefined;
  }
}

/**
 * A Responses request for a Claude model: sent to Deni AI API's /v1/messages as an Anthropic
 * Messages request, and Claude's reply (or its stream) returned as a Responses response.
 * Usage is metered on Anthropic's own numbers, as on /v1/messages.
 */
async function proxyClaudeResponses(options: {
  auth: AgentAuthContext;
  clientResult: ResponsesClientResult;
  body: ResponsesRequest;
}): Promise<Response> {
  const { auth, clientResult, body } = options;
  const stream = body.stream ?? false;
  const converted = toClaudeMessagesRequest(body, claudeResponsesInput(body));
  const context: ClaudeResponseContext = {
    request: body,
    toolNames: converted.toolNames,
    createdAt: Math.floor(Date.now() / 1000),
  };

  agentDebugLog("responses.claude_upstream_request", () => ({
    model: body.model,
    stream,
    messages: converted.body.messages.length,
    tools: converted.body.tools?.length ?? 0,
    outputConfig: converted.body.output_config,
  }));

  const upstreamTimeout = createUpstreamTimeout();
  let response: Response;
  try {
    response = await fetch(`${getDeniApiBaseUrl()}/messages`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${clientResult.client.apiKey ?? ""}`,
        "anthropic-version": "2023-06-01",
        "anthropic-beta": converted.betas.join(","),
      },
      body: JSON.stringify(applyAutomaticPromptCaching(converted.body, body.model)),
      signal: upstreamTimeout.signal,
    });
    upstreamTimeout.refresh();
  } catch (error) {
    upstreamTimeout.dispose();
    throw error;
  }

  if (!response.ok) {
    const errorBody = await response.text();
    upstreamTimeout.dispose();
    logUpstreamError(
      {
        endpoint: "responses",
        provider: clientResult.providerName,
        model: body.model,
        userId: auth.userId,
      },
      response.status,
      errorBody,
    );
    await releaseReservedUsage(auth);
    return publicUpstreamErrorResponse(response.status, errorBody);
  }

  if (!stream || !response.body) {
    let message: { usage?: unknown } | null;
    try {
      message = (await response.json()) as { usage?: unknown } | null;
    } finally {
      upstreamTimeout.dispose();
    }
    await finalizeUsage(auth, message?.usage);
    return Response.json(claudeMessageToResponse(message, context));
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  const writer = new ClaudeResponseStream(context);
  let usageSettled = false;
  let cancelled = false;

  const settle = async (): Promise<void> => {
    if (usageSettled) return;
    usageSettled = true;
    await finalizeUsage(auth, writer.usage, false);
  };

  const readable = new ReadableStream<Uint8Array>({
    async start(controller) {
      let buffer = "";
      const translate = (eventBlock: string): void => {
        const event = parseSseEventBlock(eventBlock);
        if (event === undefined) return;
        auth.usageEstimate?.observe(event);
        for (const out of writer.push(event)) {
          controller.enqueue(encoder.encode(responsesSseFrame(out)));
        }
      };
      // A stream that stopped before Claude's reply ended is reported as failed.
      const end = (): void => {
        for (const out of writer.end()) {
          controller.enqueue(encoder.encode(responsesSseFrame(out)));
        }
      };

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (cancelled) return;
          if (done) break;
          upstreamTimeout.refresh();

          buffer += decoder.decode(value, { stream: true });
          const eventBlocks = buffer.split(/\r?\n\r?\n/);
          buffer = eventBlocks.pop() ?? "";
          for (const eventBlock of eventBlocks) translate(eventBlock);
        }

        if (cancelled) return;
        buffer += decoder.decode();
        if (buffer.trim()) translate(buffer);
        end();
        await settle();
        upstreamTimeout.dispose();
        controller.close();
      } catch (error) {
        if (cancelled) return;
        upstreamTimeout.dispose();
        console.error("[Stream Error] provider=deni-ai (responses, claude):", error);
        await settle();
        end();
        controller.close();
      }
    },
    cancel() {
      cancelled = true;
      upstreamTimeout.abort();
      upstreamTimeout.dispose();
      reader.cancel().catch(() => {});
      // The client disconnected mid-stream; upstream tokens were still consumed.
      return settle().catch((error) => console.error("[Usage] finalize-on-cancel failed:", error));
    },
  });

  return new Response(readable, {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    },
  });
}

async function proxyResponsesUpstream(options: {
  auth: AgentAuthContext;
  requestId?: string;
  clientResult: ResponsesClientResult;
  providerRequest: Record<string, unknown>;
  stream: boolean;
  model: string;
}): Promise<Response> {
  const { auth, requestId, clientResult, providerRequest, stream, model } = options;
  const providerName = clientResult.providerName;
  const url = getResponsesBaseUrl();
  const headers = getResponsesHeaders(clientResult);

  const upstreamBody: Record<string, unknown> = { ...providerRequest };

  // Last-mile guard: Responses input items must be flat even when a provider
  // request was assembled by a compatibility path after normalization.
  if (upstreamBody.input !== undefined) {
    upstreamBody.input = withoutClaudeReasoning(normalizeResponsesInputItems(upstreamBody.input));
  }

  // Last-mile guard: the body sent below must never contain a client-defined
  // collaboration.* function schema reserved by the upstream model.
  assertNoReservedCollaborationToolsInUpstreamBody(upstreamBody, model);

  agentDebugLog("responses.upstream_request", () => ({
    requestId,
    provider: providerName,
    model,
    stream,
    hasContextManagement: upstreamBody.context_management !== undefined,
    store: upstreamBody.store,
    include: upstreamBody.include,
    reasoning: upstreamBody.reasoning,
  }));

  const upstreamTimeout = createUpstreamTimeout();
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(upstreamBody),
      signal: upstreamTimeout.signal,
    });
    upstreamTimeout.refresh();
  } catch (error) {
    upstreamTimeout.dispose();
    throw error;
  }

  if (!response.ok) {
    const errorBody = await response.text();
    upstreamTimeout.dispose();
    agentDebugLog("responses.upstream_error", {
      requestId,
      provider: providerName,
      status: response.status,
      bodyLength: errorBody.length,
    });
    logUpstreamError(
      { endpoint: "responses", provider: providerName, model, userId: auth.userId },
      response.status,
      errorBody,
    );
    await releaseReservedUsage(auth);
    return publicUpstreamErrorResponse(response.status, errorBody);
  }

  if (stream && response.body) {
    return createResponsesPassthroughStream(auth, response, upstreamTimeout);
  }

  let responseBody: string;
  try {
    responseBody = await response.text();
  } finally {
    upstreamTimeout.dispose();
  }
  let parsedResponse: Record<string, unknown> | null = null;
  try {
    parsedResponse = JSON.parse(responseBody) as Record<string, unknown>;
  } catch {
    parsedResponse = null;
  }

  const clientFacing =
    parsedResponse !== null
      ? (rewriteCollaborationNamesInResponsesPayload(parsedResponse) as Record<string, unknown>)
      : null;
  await finalizeUsage(auth, clientFacing?.usage ?? parsedResponse?.usage);
  return new Response(clientFacing !== null ? JSON.stringify(clientFacing) : responseBody, {
    status: response.status,
    headers: {
      "Content-Type": response.headers.get("content-type") || "application/json",
    },
  });
}

function createResponsesPassthroughStream(
  auth: AgentAuthContext,
  response: Response,
  upstreamTimeout: UpstreamTimeout,
): Response {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let usageSnapshot: Record<string, number> = {};
  let usageSettled = false;
  let cancelled = false;

  const readable = new ReadableStream({
    async start(controller) {
      let buffer = "";

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (cancelled) return;
          if (done) break;
          upstreamTimeout.refresh();

          buffer += decoder.decode(value, { stream: true });
          const eventBlocks = buffer.split(/\r?\n\r?\n/);
          buffer = eventBlocks.pop() ?? "";

          for (const eventBlock of eventBlocks) {
            usageSnapshot = collectResponsesUsageFromSseEvent(eventBlock, usageSnapshot, auth);
            const clientFacingEvent = rewriteCollaborationNamesInSseEventBlock(eventBlock);
            controller.enqueue(encoder.encode(`${clientFacingEvent}\n\n`));
          }
        }

        if (cancelled) return;
        buffer += decoder.decode();
        if (buffer.trim()) {
          usageSnapshot = collectResponsesUsageFromSseEvent(buffer, usageSnapshot, auth);
          const clientFacingEvent = rewriteCollaborationNamesInSseEventBlock(buffer);
          controller.enqueue(encoder.encode(clientFacingEvent));
        }

        usageSettled = true;
        await finalizeUsage(auth, usageSnapshot, false);
        upstreamTimeout.dispose();
        controller.close();
      } catch (error) {
        if (cancelled) return;
        upstreamTimeout.dispose();
        if (!usageSettled) {
          usageSettled = true;
          await finalizeUsage(auth, usageSnapshot, false);
        }
        controller.error(error);
      }
    },
    cancel() {
      cancelled = true;
      upstreamTimeout.abort();
      upstreamTimeout.dispose();
      reader.cancel().catch(() => {});
      if (!usageSettled) {
        usageSettled = true;
        return finalizeUsage(auth, usageSnapshot, false).catch((error) =>
          console.error("[Usage] finalize-on-cancel failed:", error),
        );
      }
    },
  });

  return new Response(readable, {
    status: response.status,
    headers: {
      "Content-Type": response.headers.get("content-type") || "text/event-stream",
      "Cache-Control": response.headers.get("cache-control") || "no-cache",
      Connection: "keep-alive",
    },
  });
}

function collectResponsesUsageFromSseEvent(
  eventBlock: string,
  usageSnapshot: Record<string, number>,
  auth: AgentAuthContext,
): Record<string, number> {
  const payload = eventBlock
    .split(/\r?\n/)
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trimStart())
    .join("\n");

  if (!payload || payload === "[DONE]") {
    return usageSnapshot;
  }

  try {
    const event = JSON.parse(payload) as {
      type?: string;
      response?: { usage?: unknown };
      usage?: unknown;
      item?: { usage?: unknown };
    };

    auth.usageEstimate?.observe(event);

    if (event.response?.usage) {
      return mergeUsageSnapshot(usageSnapshot, event.response.usage);
    }

    if (event.usage) {
      return mergeUsageSnapshot(usageSnapshot, event.usage);
    }

    if (event.item?.usage) {
      return mergeUsageSnapshot(usageSnapshot, event.item.usage);
    }
  } catch {
    return usageSnapshot;
  }

  return usageSnapshot;
}

interface ChatStreamDebugSummary {
  chunks: number;
  contentDeltaChars: number;
  finishReasons: string[];
  toolCallDeltas: Array<{
    index?: number;
    id?: unknown;
    type?: unknown;
    name?: unknown;
    argumentsLength?: number;
  }>;
}

function createChatStreamDebugSummary(): ChatStreamDebugSummary {
  return {
    chunks: 0,
    contentDeltaChars: 0,
    finishReasons: [],
    toolCallDeltas: [],
  };
}

function collectChatDebugFromSseEvent(eventBlock: string, summary: ChatStreamDebugSummary): void {
  // This is a debug-only second JSON.parse pass over every SSE chunk —
  // skip it entirely unless debug logging is on.
  if (!AGENT_DEBUG_LOGS_ENABLED) {
    return;
  }

  const payload = eventBlock
    .split(/\r?\n/)
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trimStart())
    .join("\n");

  if (!payload || payload === "[DONE]") {
    return;
  }

  try {
    const event = JSON.parse(payload) as {
      choices?: Array<{
        delta?: {
          content?: unknown;
          tool_calls?: unknown;
          toolCalls?: unknown;
        };
        finish_reason?: unknown;
        finishReason?: unknown;
      }>;
    };

    summary.chunks += 1;

    for (const choice of event.choices ?? []) {
      if (typeof choice.delta?.content === "string") {
        summary.contentDeltaChars += choice.delta.content.length;
      }

      const finishReason = choice.finish_reason ?? choice.finishReason;
      if (typeof finishReason === "string") {
        summary.finishReasons.push(finishReason);
      }

      const toolCalls = Array.isArray(choice.delta?.tool_calls)
        ? choice.delta.tool_calls
        : Array.isArray(choice.delta?.toolCalls)
          ? choice.delta.toolCalls
          : [];

      for (const toolCall of toolCalls) {
        if (!toolCall || typeof toolCall !== "object" || Array.isArray(toolCall)) {
          continue;
        }

        const toolCallRecord = toolCall as Record<string, unknown>;
        const fn =
          toolCallRecord.function &&
          typeof toolCallRecord.function === "object" &&
          !Array.isArray(toolCallRecord.function)
            ? (toolCallRecord.function as Record<string, unknown>)
            : {};

        summary.toolCallDeltas.push({
          index: typeof toolCallRecord.index === "number" ? toolCallRecord.index : undefined,
          id: toolCallRecord.id,
          type: toolCallRecord.type,
          name: fn.name,
          argumentsLength: typeof fn.arguments === "string" ? fn.arguments.length : undefined,
        });
      }
    }
  } catch {
    return;
  }
}

function summarizeChatCompletionResponse(response: unknown): Record<string, unknown> {
  if (!response || typeof response !== "object" || Array.isArray(response)) {
    return { type: typeof response };
  }

  const record = response as Record<string, unknown>;
  return {
    id: record.id,
    model: record.model,
    choices: Array.isArray(record.choices)
      ? record.choices.map((choice) => {
          if (!choice || typeof choice !== "object" || Array.isArray(choice)) {
            return { type: typeof choice };
          }

          const choiceRecord = choice as Record<string, unknown>;
          return {
            index: choiceRecord.index,
            finishReason: choiceRecord.finish_reason ?? choiceRecord.finishReason,
            message: summarizeChatMessage(choiceRecord.message),
          };
        })
      : undefined,
    usage: record.usage,
  };
}

/**
 * POST /v1/agent/chat/completions
 * OpenAI-style agent endpoint using official SDKs
 */
router.post("/agent/chat/completions", validateAgentRequest, validateAgentAuth, async (c) => {
  const auth = c.get("agentAuth") as AgentAuthContext;
  const requestId = crypto.randomUUID();

  try {
    const body = c.get("validatedBody") as AgentRequest;
    const {
      messages,
      model,
      stream,
      temperature,
      max_tokens,
      top_p,
      frequency_penalty,
      presence_penalty,
      reasoning_effort,
      tools,
      tool_choice,
    } = body;
    const hasToolResult = hasChatToolResult(messages);

    agentDebugLog("chat.request", () => ({
      requestId,
      model,
      stream: stream ?? false,
      hasToolResult,
      toolChoice: summarizeToolChoice(tool_choice),
      tools: summarizeTools(tools),
      messages: summarizeChatMessages(messages),
    }));

    // model is guaranteed to exist after validateAgentAuth middleware
    const clientResult = getClient(model);
    if ("error" in clientResult) {
      console.error(`[Provider config] model=${model} user=${auth.userId} ${clientResult.error}`);
      agentDebugLog("chat.provider_error", {
        requestId,
        error: clientResult.error,
      });
      await releaseReservedUsage(auth);
      return c.json(
        {
          error: {
            message: "Internal server error",
            type: "server_error",
            param: null,
            code: "missing_provider_key",
          },
        },
        500,
      );
    }

    // Deni AI API's /v1/chat/completions, for every model.
    const { client, providerName } = clientResult;
    const normalizedToolChoice =
      tools && tools.length > 0
        ? normalizeOpenAIChatToolChoice(tool_choice, hasToolResult)
        : undefined;

    // OpenAI SDK types lag newer effort value (`max`); pass through as-is.
    const requestParams = {
      model,
      messages,
      stream: stream ?? false,
      stream_options: stream ? { include_usage: true } : undefined,
      temperature,
      max_tokens,
      top_p,
      frequency_penalty,
      presence_penalty,
      ...(reasoning_effort ? { reasoning_effort: reasoning_effort as OpenAI.ReasoningEffort } : {}),
      tools: tools && tools.length > 0 ? tools : undefined,
      tool_choice: normalizedToolChoice,
    } as
      | OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming
      | OpenAI.Chat.Completions.ChatCompletionCreateParamsStreaming;

    assertNoReservedCollaborationToolsInUpstreamBody(
      requestParams as unknown as Record<string, unknown>,
      model,
    );

    agentDebugLog("chat.upstream_request", () => ({
      requestId,
      provider: providerName,
      model,
      stream: requestParams.stream,
      toolChoice: summarizeToolChoice(normalizedToolChoice),
      tools: summarizeTools(requestParams.tools),
      messages: summarizeChatMessages(messages),
    }));

    if (stream) {
      const upstreamTimeout = createUpstreamTimeout();
      let streamResponse: AsyncIterable<OpenAI.Chat.Completions.ChatCompletionChunk>;
      try {
        streamResponse = await client.chat.completions.create(
          {
            ...requestParams,
            stream: true,
          },
          {
            signal: upstreamTimeout.signal,
          },
        );
        upstreamTimeout.refresh();
      } catch (error) {
        upstreamTimeout.dispose();
        throw error;
      }

      // Convert OpenAI stream to SSE Response
      const encoder = new TextEncoder();
      let usageSnapshot: Record<string, number> = {};
      let usageSettled = false;
      let cancelled = false;
      const readable = new ReadableStream({
        async start(controller) {
          const streamDebug = createChatStreamDebugSummary();

          try {
            for await (const chunk of streamResponse) {
              if (cancelled) return;
              upstreamTimeout.refresh();
              auth.usageEstimate?.observe(chunk);
              const clientFacingChunk = rewriteCollaborationNamesInChatPayload(
                chunk,
              ) as typeof chunk;
              if (clientFacingChunk.usage) {
                usageSnapshot = mergeUsageSnapshot(usageSnapshot, clientFacingChunk.usage);
              }
              const data = JSON.stringify(clientFacingChunk);
              collectChatDebugFromSseEvent(`data: ${data}\n\n`, streamDebug);
              controller.enqueue(encoder.encode(`data: ${data}\n\n`));
            }
            if (cancelled) return;
            usageSettled = true;
            await finalizeUsage(auth, usageSnapshot, false);
            upstreamTimeout.dispose();
            agentDebugLog("chat.stream_complete", {
              requestId,
              provider: providerName,
              usage: usageSnapshot,
              stream: streamDebug,
            });
            controller.enqueue(encoder.encode("data: [DONE]\n\n"));
            controller.close();
          } catch (error) {
            if (cancelled) return;
            upstreamTimeout.dispose();
            agentDebugLog("chat.stream_error", {
              requestId,
              provider: providerName,
              error: error instanceof Error ? error.message : String(error),
            });
            console.error(`[Stream Error] provider=${providerName}:`, error);
            if (!usageSettled) {
              usageSettled = true;
              await finalizeUsage(auth, usageSnapshot, false);
            }
            controller.error(error);
          }
        },
        cancel() {
          cancelled = true;
          upstreamTimeout.abort();
          upstreamTimeout.dispose();
          // The client disconnected mid-stream; upstream tokens were still
          // consumed, so meter what we have observed so far.
          if (!usageSettled) {
            usageSettled = true;
            return finalizeUsage(auth, usageSnapshot, false).catch((error) =>
              console.error("[Usage] finalize-on-cancel failed:", error),
            );
          }
        },
      });

      return new Response(readable, {
        status: 200,
        headers: {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
          Connection: "keep-alive",
        },
      });
    }

    // Non-streaming request
    const upstreamTimeout = createUpstreamTimeout();
    let response: OpenAI.Chat.Completions.ChatCompletion;
    try {
      response = await client.chat.completions.create(
        {
          ...requestParams,
          stream: false,
        },
        { signal: upstreamTimeout.signal },
      );
      upstreamTimeout.refresh();
    } catch (error) {
      upstreamTimeout.dispose();
      throw error;
    }
    upstreamTimeout.dispose();
    const clientFacingResponse = rewriteCollaborationNamesInChatPayload(
      response,
    ) as typeof response;

    await finalizeUsage(auth, clientFacingResponse.usage);
    agentDebugLog("chat.response", () => ({
      requestId,
      provider: providerName,
      response: summarizeChatCompletionResponse(clientFacingResponse),
    }));
    return c.json(clientFacingResponse, 200);
  } catch (error) {
    await releaseReservedUsage(auth);
    agentDebugLog("chat.error", {
      requestId,
      error: error instanceof Error ? error.message : String(error),
    });
    console.error("Agent error:", error);

    if (error instanceof OpenAI.APIError) {
      const statusCode = (error.status || 500) as ContentfulStatusCode;
      return c.json(
        {
          error: {
            message: publicErrorMessage(statusCode, error.code),
            type: error.type || "api_error",
            param: null,
            code: error.code || null,
          },
        },
        statusCode,
      );
    }

    return c.json(
      {
        error: {
          message: "Internal server error",
          type: "server_error",
          param: null,
          code: null,
        },
      },
      500,
    );
  }
});

/**
 * POST /v1/agent/responses
 * OpenAI Responses API compatible endpoint with retained reasoning defaults.
 * Compaction is client-driven via POST /agent/responses/compact.
 * Claude models are served here too, through Anthropic's Messages API (`proxyClaudeResponses`).
 */
router.post("/agent/responses", validateResponsesRequest, validateAgentAuth, async (c) => {
  const auth = c.get("agentAuth") as AgentAuthContext;

  try {
    const body = c.get("validatedBody") as ResponsesRequest;
    const clientResult = getClient(body.model);

    if ("error" in clientResult) {
      console.error(
        `[Provider config] model=${body.model} user=${auth.userId} ${clientResult.error}`,
      );
      await releaseReservedUsage(auth);
      return c.json(
        {
          error: {
            message: "Internal server error",
            type: "server_error",
            param: null,
            code: "missing_provider_key",
          },
        },
        500,
      );
    }

    if (isAnthropicModel(body.model)) {
      return await proxyClaudeResponses({ auth, clientResult, body });
    }

    return await proxyResponsesUpstream({
      auth,
      clientResult,
      providerRequest: toDeniResponsesRequest(normalizeResponsesRequest(body)),
      stream: body.stream ?? false,
      model: body.model,
    });
  } catch (error) {
    await releaseReservedUsage(auth);
    console.error("Agent responses error:", error);

    if (error instanceof OpenAI.APIError) {
      const statusCode = (error.status || 500) as ContentfulStatusCode;
      return c.json(
        {
          error: {
            message: publicErrorMessage(statusCode, error.code),
            type: error.type || "api_error",
            param: null,
            code: error.code || null,
          },
        },
        statusCode,
      );
    }

    return c.json(
      {
        error: {
          message: "Internal server error",
          type: "server_error",
          param: null,
          code: null,
        },
      },
      500,
    );
  }
});

/**
 * POST /v1/agent/responses/compact
 * Standalone compaction for long-running agent context windows.
 * Returns a compacted window (including encrypted compaction item) for the
 * next /responses call. See OpenAI compaction guide.
 */
router.post(
  "/agent/responses/compact",
  validateResponsesCompactRequest,
  validateAgentAuth,
  async (c) => {
    const auth = c.get("agentAuth") as AgentAuthContext;

    try {
      const body = c.get("validatedBody") as ResponsesCompactRequest;
      const clientResult = getClient(body.model);

      if ("error" in clientResult) {
        console.error(
          `[Provider config] model=${body.model} user=${auth.userId} ${clientResult.error}`,
        );
        await releaseReservedUsage(auth);
        return c.json(
          {
            error: {
              message: "Internal server error",
              type: "server_error",
              param: null,
              code: "missing_provider_key",
            },
          },
          500,
        );
      }

      const compactBody = normalizeCompactRequest(body);
      compactBody.input = withoutClaudeReasoning(compactBody.input);
      const compactUrl = `${getResponsesBaseUrl()}/compact`;
      const headers = getResponsesHeaders(clientResult);

      const upstreamTimeout = createUpstreamTimeout();
      let response: Response;
      try {
        response = await fetch(compactUrl, {
          method: "POST",
          headers,
          body: JSON.stringify(compactBody),
          signal: upstreamTimeout.signal,
        });
        upstreamTimeout.refresh();
      } catch (error) {
        upstreamTimeout.dispose();
        throw error;
      }

      if (!response.ok) {
        const errorBody = await response.text();
        upstreamTimeout.dispose();
        logUpstreamError(
          {
            endpoint: "responses.compact",
            provider: clientResult.providerName,
            model: body.model,
            userId: auth.userId,
          },
          response.status,
          errorBody,
        );
        await releaseReservedUsage(auth);
        return publicUpstreamErrorResponse(response.status, errorBody);
      }

      let responseBody: string;
      try {
        responseBody = await response.text();
      } finally {
        upstreamTimeout.dispose();
      }
      let parsedResponse: Record<string, unknown> | null = null;
      try {
        parsedResponse = JSON.parse(responseBody) as Record<string, unknown>;
      } catch {
        parsedResponse = null;
      }

      const clientFacing =
        parsedResponse !== null
          ? (rewriteCollaborationNamesInResponsesPayload(parsedResponse) as Record<string, unknown>)
          : null;
      await finalizeUsage(auth, clientFacing?.usage ?? parsedResponse?.usage);
      return new Response(clientFacing !== null ? JSON.stringify(clientFacing) : responseBody, {
        status: response.status,
        headers: {
          "Content-Type": response.headers.get("content-type") || "application/json",
        },
      });
    } catch (error) {
      await releaseReservedUsage(auth);
      console.error("Agent responses compact error:", error);
      return c.json(
        {
          error: {
            message: "Internal server error",
            type: "server_error",
            param: null,
            code: null,
          },
        },
        500,
      );
    }
  },
);

/**
 * POST /v1/messages
 * Anthropic-compatible endpoint for Claude Code, through Deni AI API's /v1/messages (which
 * passes the Anthropic format on unchanged and fails over to Anthropic's own API).
 *
 * Aliases for clients that nest Anthropic paths under an agent base URL:
 *   POST /v1/agent/messages
 *   POST /v1/agent/v1/messages
 */
for (const messagesPath of ["/messages", "/agent/messages", "/agent/v1/messages"] as const) {
  router.post(messagesPath, validateAnthropicRequest, validateAgentAuth, async (c) => {
    const auth = c.get("agentAuth") as AgentAuthContext;

    try {
      const body = c.get("validatedBody") as Anthropic.Messages.MessageCreateParams;
      const { model, stream } = body;

      const clientResult = getClient(model);
      if ("error" in clientResult) {
        console.error(`[Provider config] model=${model} user=${auth.userId} ${clientResult.error}`);
        await releaseReservedUsage(auth);
        return c.json(
          {
            error: {
              message: "Internal server error",
              type: "server_error",
              param: null,
              code: "missing_provider_key",
            },
          },
          500,
        );
      }

      // Anthropic ids (`claude-sonnet-5-5`) as the catalog ids Deni AI API knows.
      const deniModel = resolveAvailableModelId(
        model.startsWith("anthropic/") ? model : `anthropic/${model}`,
      );

      // Pass through Anthropic format, but do not keep forcing tool use after a tool result.
      const deniBody = applyAutomaticPromptCaching(
        {
          ...body,
          model: deniModel,
          tool_choice: normalizeAnthropicToolChoiceAfterToolResult(body),
        },
        deniModel,
      );

      const upstreamTimeout = createUpstreamTimeout();
      let response: Response;
      try {
        response = await fetch(`${getDeniApiBaseUrl()}/messages`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${clientResult.client.apiKey ?? ""}`,
            ...forwardedAnthropicHeaders(c.req.raw.headers),
          },
          body: JSON.stringify(deniBody),
          signal: upstreamTimeout.signal,
        });
        upstreamTimeout.refresh();
      } catch (error) {
        upstreamTimeout.dispose();
        throw error;
      }

      if (!response.ok) {
        const errorBody = await response.text();
        upstreamTimeout.dispose();
        logUpstreamError(
          { endpoint: "messages", provider: clientResult.providerName, model, userId: auth.userId },
          response.status,
          errorBody,
        );
        await releaseReservedUsage(auth);
        return publicUpstreamErrorResponse(response.status, errorBody);
      }

      if (stream && response.body) {
        // Pipe the SSE stream directly from Deni AI API to the client.
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let usageSnapshot: Record<string, number> = {};
        let usageSettled = false;
        let cancelled = false;
        const readable = new ReadableStream({
          async start(controller) {
            let buffer = "";

            try {
              while (true) {
                const { done, value } = await reader.read();
                if (cancelled) return;
                if (done) break;
                upstreamTimeout.refresh();

                buffer += decoder.decode(value, { stream: true });
                const eventBlocks = buffer.split(/\r?\n\r?\n/);
                buffer = eventBlocks.pop() ?? "";
                for (const eventBlock of eventBlocks) {
                  usageSnapshot = collectAnthropicUsageFromSseEvent(
                    eventBlock,
                    usageSnapshot,
                    auth,
                  );
                }

                controller.enqueue(value);
              }

              if (cancelled) return;
              buffer += decoder.decode();
              if (buffer.trim()) {
                usageSnapshot = collectAnthropicUsageFromSseEvent(buffer, usageSnapshot, auth);
              }

              usageSettled = true;
              await finalizeUsage(auth, usageSnapshot, false);
              upstreamTimeout.dispose();
              controller.close();
            } catch (error) {
              if (cancelled) return;
              upstreamTimeout.dispose();
              console.error("[Stream Error] provider=deni-ai (messages):", error);
              if (!usageSettled) {
                usageSettled = true;
                await finalizeUsage(auth, usageSnapshot, false);
              }
              controller.error(error);
            }
          },
          cancel() {
            cancelled = true;
            upstreamTimeout.abort();
            upstreamTimeout.dispose();
            reader.cancel().catch(() => {});
            // The client disconnected mid-stream; upstream tokens were still
            // consumed, so meter what we have observed so far.
            if (!usageSettled) {
              usageSettled = true;
              return finalizeUsage(auth, usageSnapshot, false).catch((error) =>
                console.error("[Usage] finalize-on-cancel failed:", error),
              );
            }
          },
        });

        return new Response(readable, {
          status: response.status,
          headers: {
            "Content-Type": "text/event-stream",
            "Cache-Control": "no-cache",
            Connection: "keep-alive",
          },
        });
      }

      // Non-streaming: pass through the response directly
      let responseBody: string;
      try {
        responseBody = await response.text();
      } finally {
        upstreamTimeout.dispose();
      }
      let parsedResponse: { usage?: unknown } | null = null;

      try {
        parsedResponse = JSON.parse(responseBody) as { usage?: unknown };
      } catch {
        parsedResponse = null;
      }

      await finalizeUsage(auth, parsedResponse?.usage);
      return new Response(responseBody, {
        status: response.status,
        headers: {
          "Content-Type": response.headers.get("content-type") || "application/json",
        },
      });
    } catch (error) {
      await releaseReservedUsage(auth);
      console.error("Anthropic endpoint error:", error);
      return c.json(
        {
          error: {
            message: "Internal server error",
            type: "server_error",
            param: null,
            code: null,
          },
        },
        500,
      );
    }
  });
}

export { router as agentRouter };
