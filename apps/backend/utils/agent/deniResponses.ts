import { getModelDefinition } from "./models";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Whether the request declares a tool: in `tools`, or in an `additional_tools` input item. */
function declaresTools(request: Record<string, unknown>): boolean {
  if (Array.isArray(request.tools) && request.tools.length > 0) {
    return true;
  }
  return (
    Array.isArray(request.input) &&
    request.input.some(
      (item) =>
        isRecord(item) &&
        item.type === "additional_tools" &&
        Array.isArray(item.tools) &&
        item.tools.length > 0,
    )
  );
}

/**
 * The request for Deni AI API's /v1/responses: the normalized Responses request as it is.
 *
 * Deni AI API hands a Responses request to its upstream unchanged, so reasoning, include,
 * store, input items such as `additional_tools` (how Codex declares its tools), and the
 * Responses content parts must reach it in the Responses form. Rewritten into Chat
 * Completions shapes, as this function did while Deni AI API rebuilt every request as a chat
 * completion, the upstream refuses the request and Deni AI API falls back to that rebuild,
 * which has no form for namespace and custom tools.
 */
export function toDeniResponsesRequest(request: Record<string, unknown>): Record<string, unknown> {
  const next: Record<string, unknown> = { ...request };

  // Where Deni AI API still builds the reply from a chat completion, it caps the output at
  // 1024 tokens when this is missing.
  const maxOutputTokens =
    next.max_output_tokens ?? getModelDefinition(String(request.model))?.maxOutputTokens;
  if (maxOutputTokens !== undefined) {
    next.max_output_tokens = maxOutputTokens;
  }

  // A chat upstream refuses a tool_choice sent without tools.
  if (!declaresTools(next)) {
    delete next.tool_choice;
  }

  return next;
}
