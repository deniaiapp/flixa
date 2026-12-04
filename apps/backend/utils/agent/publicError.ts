/**
 * Client-facing error payloads that never expose internal or upstream
 * details (exception messages, provider bodies, env var names). Only the
 * status code and short machine-readable `type` / `code` identifiers are
 * forwarded so clients can still branch on e.g. `context_length_exceeded`.
 */

export interface PublicErrorBody {
  error: {
    message: string;
    type: string;
    param: null;
    code: string | null;
  };
}

const IDENTIFIER_PATTERN = /^[a-z0-9_.-]{1,64}$/i;

/**
 * Codes whose message says what the user has to do, which the status alone does not:
 * `content_blocked` is Deni AI API's 400 for a request the model provider's content filter
 * refused. The text is ours, not the provider's.
 */
const PUBLIC_CODE_MESSAGES = new Map<string, string>([
  [
    "content_blocked",
    "The request was blocked by the model provider's content filter. Change the content and try again.",
  ],
]);

export function publicErrorMessage(status: number, code?: unknown): string {
  const codeMessage = typeof code === "string" ? PUBLIC_CODE_MESSAGES.get(code) : undefined;
  if (codeMessage) return codeMessage;
  if (status === 400 || status === 422) return "Invalid request";
  if (status === 401) return "Authentication failed";
  if (status === 403) return "Permission denied";
  if (status === 404) return "Not found";
  if (status === 408 || status === 504) return "Request timed out";
  if (status === 413) return "Request too large";
  if (status === 429) return "Too many requests";
  if (status === 503 || status === 529) return "Service temporarily unavailable";
  if (status >= 500) return "Internal server error";
  return "Request failed";
}

function defaultErrorType(status: number): string {
  if (status === 401) return "authentication_error";
  if (status === 403) return "permission_error";
  if (status === 429) return "rate_limit_error";
  if (status >= 500) return "server_error";
  return "invalid_request_error";
}

function safeIdentifier(value: unknown): string | null {
  return typeof value === "string" && IDENTIFIER_PATTERN.test(value) ? value : null;
}

export function publicErrorBody(
  status: number,
  options: { type?: unknown; code?: unknown } = {},
): PublicErrorBody {
  return {
    error: {
      message: publicErrorMessage(status, options.code),
      type: safeIdentifier(options.type) ?? defaultErrorType(status),
      param: null,
      code: safeIdentifier(options.code),
    },
  };
}

/** Extracts only `type` / `code` from an upstream error body (OpenAI or Anthropic shape). */
function parseUpstreamErrorIdentifiers(rawBody: string): {
  type?: unknown;
  code?: unknown;
} {
  try {
    const parsed = JSON.parse(rawBody) as {
      error?: { type?: unknown; code?: unknown } | unknown;
    };
    const error = parsed?.error;
    if (error && typeof error === "object") {
      const { type, code } = error as { type?: unknown; code?: unknown };
      return { type, code };
    }
  } catch {
    // Non-JSON upstream body: fall back to status-derived defaults.
  }
  return {};
}

const MAX_LOGGED_UPSTREAM_BODY_LENGTH = 2_000;

/**
 * Logs an upstream non-2xx response on the server. The client only gets the
 * sanitized body, so this line is the one place the provider's reason is kept.
 */
export function logUpstreamError(
  context: { endpoint: string; provider: string; model: string; userId?: string },
  status: number,
  rawBody: string,
): void {
  const body = rawBody.replace(/\s+/g, " ").trim();
  const preview =
    body.length > MAX_LOGGED_UPSTREAM_BODY_LENGTH
      ? `${body.slice(0, MAX_LOGGED_UPSTREAM_BODY_LENGTH)}... [truncated]`
      : body;
  console.error(
    `[Upstream error] endpoint=${context.endpoint} provider=${context.provider} model=${context.model} status=${status}` +
      `${context.userId ? ` user=${context.userId}` : ""} body=${preview || "(empty)"}`,
  );
}

/** Replaces an upstream non-2xx body with a sanitized JSON error. */
export function publicUpstreamErrorResponse(status: number, rawBody: string): Response {
  return Response.json(publicErrorBody(status, parseUpstreamErrorIdentifiers(rawBody)), { status });
}
