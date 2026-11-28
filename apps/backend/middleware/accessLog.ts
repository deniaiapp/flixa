import { Context, Next } from "hono";
import { redactApiKeyFromRequestHeaders } from "../utils/deni/auth";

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

/**
 * `type=` / `code=` of a 5xx JSON error body, so the status line says which
 * failure it was (`missing_provider_key`, an upstream `server_error`, ...).
 */
async function serverErrorExtras(c: Context): Promise<string[]> {
  if (c.res.status < 500) return [];
  const contentType = c.res.headers.get("content-type")?.toLowerCase() ?? "";
  if (!contentType.includes("application/json")) return [];

  try {
    const parsed = (await c.res.clone().json()) as { error?: unknown; type?: unknown };
    const error = (parsed?.error && typeof parsed.error === "object" ? parsed.error : parsed) as {
      type?: unknown;
      code?: unknown;
    };
    const extras: string[] = [];
    for (const key of ["type", "code"] as const) {
      const value = error?.[key];
      if (typeof value === "string" && IDENTIFIER_PATTERN.test(value)) {
        extras.push(`${key}=${value}`);
      }
    }
    return extras;
  } catch {
    return [];
  }
}

/**
 * Request access log. Outside production it includes a redacted API key
 * fingerprint when present (Bearer / x-api-key), never the full secret.
 */
export async function accessLog(c: Context, next: Next): Promise<void> {
  const method = c.req.method;
  const path = requestPath(c);
  const startedAt = Date.now();

  console.log(`<-- ${method} ${path}`);
  await next();

  const extras: string[] = [];
  const userId = requestUserId(c);
  if (userId) extras.push(`user=${userId}`);
  extras.push(...(await serverErrorExtras(c)));

  if (process.env.NODE_ENV !== "production") {
    const apiKey = redactApiKeyFromRequestHeaders(c.req.raw.headers);
    if (apiKey) extras.push(`key=${apiKey}`);
  }

  const extra = extras.length > 0 ? ` ${extras.join(" ")}` : "";
  console.log(`--> ${method} ${path} ${c.res.status} ${Date.now() - startedAt}ms${extra}`);
}
