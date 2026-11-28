import type { Context, Next } from "hono";
import { redactApiKeyFromRequestHeaders } from "../utils/deni/auth";
import { recordHttpErrorLog } from "../utils/httpErrorLog";

function requestPath(c: Context): string {
  const url = c.req.url;
  const slash = url.indexOf("/", 8);
  return slash === -1 ? c.req.path : url.slice(slash);
}

function requestUserId(c: Context): string | undefined {
  const fromKeyOnly = c.get("agentUserId") as string | undefined;
  if (fromKeyOnly) return fromKeyOnly;
  const auth = c.get("agentAuth") as { userId?: string } | undefined;
  return auth?.userId;
}

const IDENTIFIER_PATTERN = /^[a-z0-9_.-]{1,64}$/i;
const MAX_ERROR_JSON_BYTES = 16 * 1024;
const NO_IDENTIFIERS = { type: null, code: null };

function identifier(value: unknown): string | null {
  return typeof value === "string" && IDENTIFIER_PATTERN.test(value) ? value : null;
}

/** Read only small JSON error responses, leaving the original response untouched. */
async function errorIdentifiers(
  response: Response,
): Promise<{ type: string | null; code: string | null }> {
  if (!response.headers.get("content-type")?.toLowerCase().includes("application/json")) {
    return NO_IDENTIFIERS;
  }

  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    reader = response.clone().body?.getReader();
    if (!reader) return NO_IDENTIFIERS;

    const decoder = new TextDecoder();
    let bytes = 0;
    let body = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_ERROR_JSON_BYTES) {
        // A tee branch's cancellation can wait for the original body to be read.
        void reader.cancel().catch(() => {});
        return NO_IDENTIFIERS;
      }
      body += decoder.decode(value, { stream: true });
    }
    const parsed = JSON.parse(body + decoder.decode()) as { error?: unknown } | null;
    const error = (parsed?.error && typeof parsed.error === "object" ? parsed.error : parsed) as {
      type?: unknown;
      code?: unknown;
    } | null;
    return { type: identifier(error?.type), code: identifier(error?.code) };
  } catch {
    return NO_IDENTIFIERS;
  } finally {
    reader?.releaseLock();
  }
}

/**
 * Keep API error metadata for the admin view even with console access logs off.
 * Outside production, console logs can also show a redacted API key fingerprint.
 */
export async function accessLog(c: Context, next: Next, logToConsole = true): Promise<void> {
  const method = c.req.method;
  const path = c.req.path;
  const consolePath = logToConsole ? requestPath(c) : path;
  const startedAt = Date.now();

  if (logToConsole) console.log(`<-- ${method} ${consolePath}`);
  await next();

  const status = c.res.status;
  const durationMs = Date.now() - startedAt;
  const isApiError = status >= 400 && (path === "/v1" || path.startsWith("/v1/"));
  const { type, code } =
    isApiError || (logToConsole && status >= 500) ? await errorIdentifiers(c.res) : NO_IDENTIFIERS;

  if (isApiError) {
    recordHttpErrorLog({ method, path: path.slice(0, 512), status, durationMs, type, code });
  }
  if (!logToConsole) return;

  const extras: string[] = [];
  const userId = requestUserId(c);
  if (userId) extras.push(`user=${userId}`);
  if (status >= 500) {
    if (type) extras.push(`type=${type}`);
    if (code) extras.push(`code=${code}`);
  }

  if (process.env.NODE_ENV !== "production") {
    const apiKey = redactApiKeyFromRequestHeaders(c.req.raw.headers);
    if (apiKey) extras.push(`key=${apiKey}`);
  }

  const extra = extras.length > 0 ? ` ${extras.join(" ")}` : "";
  console.log(`--> ${method} ${consolePath} ${status} ${durationMs}ms${extra}`);
}
