/**
 * Web search for the Flixa agent's `WebSearch` tool (`POST /v1/agent/search`).
 *
 * The search itself is Deni AI API's (`POST /v1/search`, with the key the
 * backend uses there for OpenAI models), which answers with what the search
 * cost in dollars. That cost is what the user's usage is charged, at the rate
 * the usage tiers are built on (see `usage-tiers.ts`): 1M units = $0.50.
 */

/** Usage units per microdollar: $0.50 buys 1,000,000 units. */
const USAGE_UNITS_PER_MICRODOLLAR = 2;

/**
 * What a search is expected to cost in microdollars, to reserve usage before
 * it runs: a request, and the text of each result. Deni AI API's own estimate
 * (`estimateSearchCostMicros`); the charge is the cost it reports afterwards.
 */
const SEARCH_REQUEST_MICROS = 7_000;
const SEARCH_RESULT_MICROS = 1_000;

export const WEB_SEARCH_LIMITS = {
  queryChars: 2_000,
  maxResults: 10,
  defaultResults: 5,
  minCharacters: 200,
  maxCharacters: 20_000,
  maxDomains: 50,
} as const;

const DENI_SEARCH_TIMEOUT_MS = 40_000;

export interface WebSearchRequest {
  query: string;
  num_results: number;
  max_characters?: number;
  include_domains?: string[];
  exclude_domains?: string[];
}

export interface WebSearchResult {
  title: string;
  url: string;
  published_date: string | null;
  text: string;
}

export interface WebSearchOutcome {
  results: WebSearchResult[];
  costMicros: number;
}

/** A failure of the search itself, in the shape the route answers with. */
export class WebSearchError extends Error {
  constructor(
    message: string,
    readonly status: 502 | 503 | 504,
    readonly code: "upstream_error" | "search_unavailable",
  ) {
    super(message);
    this.name = "WebSearchError";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isIntegerIn(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;
}

function isDomainList(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length <= WEB_SEARCH_LIMITS.maxDomains &&
    value.every((entry) => typeof entry === "string" && entry.trim() !== "" && entry.length <= 255)
  );
}

/**
 * The request body, checked before any usage is reserved for it. Resolves to
 * the request, or to the parameter at fault and what is wrong with it.
 */
export function parseWebSearchRequest(
  body: unknown,
): { request: WebSearchRequest } | { param: string | null; message: string } {
  if (!isRecord(body)) {
    return { param: null, message: "The request body must be a JSON object." };
  }
  const query = typeof body.query === "string" ? body.query.trim() : "";
  if (!query || query.length > WEB_SEARCH_LIMITS.queryChars) {
    return {
      param: "query",
      message: `query is required and must be at most ${WEB_SEARCH_LIMITS.queryChars} characters.`,
    };
  }
  const request: WebSearchRequest = { query, num_results: WEB_SEARCH_LIMITS.defaultResults };
  if (body.num_results !== undefined) {
    if (!isIntegerIn(body.num_results, 1, WEB_SEARCH_LIMITS.maxResults)) {
      return {
        param: "num_results",
        message: `num_results must be an integer from 1 to ${WEB_SEARCH_LIMITS.maxResults}.`,
      };
    }
    request.num_results = body.num_results;
  }
  if (body.max_characters !== undefined) {
    const { minCharacters, maxCharacters } = WEB_SEARCH_LIMITS;
    if (!isIntegerIn(body.max_characters, minCharacters, maxCharacters)) {
      return {
        param: "max_characters",
        message: `max_characters must be an integer from ${minCharacters} to ${maxCharacters}.`,
      };
    }
    request.max_characters = body.max_characters;
  }
  for (const param of ["include_domains", "exclude_domains"] as const) {
    const value = body[param];
    if (value === undefined) continue;
    if (!isDomainList(value)) {
      return {
        param,
        message: `${param} must be a list of at most ${WEB_SEARCH_LIMITS.maxDomains} domain names.`,
      };
    }
    if (value.length > 0) request[param] = value.map((entry) => entry.trim());
  }
  if (request.include_domains && request.exclude_domains) {
    return {
      param: "exclude_domains",
      message: "Use either include_domains or exclude_domains, not both.",
    };
  }
  return { request };
}

/** Usage units for a search that cost this many microdollars. */
export function searchUsageUnits(costMicros: number): number {
  return Math.max(0, Math.ceil(costMicros * USAGE_UNITS_PER_MICRODOLLAR));
}

/** Usage units to reserve before a search for this many results. */
export function searchReservationUnits(numResults: number): number {
  return searchUsageUnits(SEARCH_REQUEST_MICROS + numResults * SEARCH_RESULT_MICROS);
}

/**
 * Ask Deni AI API for the search. Throws a `WebSearchError` when it cannot be
 * had; what Deni AI API says about its own account (credits, key) stays in the
 * log and is never the user's message.
 */
export async function requestDeniSearch(
  request: WebSearchRequest,
  options: { signal?: AbortSignal; fetch?: typeof fetch } = {},
): Promise<WebSearchOutcome> {
  const apiKey = process.env.DENI_AI_API_KEY;
  if (!apiKey) {
    throw new WebSearchError(
      "Web search is not available on this server.",
      503,
      "search_unavailable",
    );
  }
  const baseUrl = (process.env.DENI_AI_API_BASE_URL || "https://api.deniai.app/v1").replace(
    /\/$/,
    "",
  );
  const timeout = AbortSignal.timeout(DENI_SEARCH_TIMEOUT_MS);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;

  let response: Response;
  try {
    response = await (options.fetch ?? fetch)(`${baseUrl}/search`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
      body: JSON.stringify(request),
      signal,
    });
  } catch (error) {
    if (options.signal?.aborted) throw error;
    if (timeout.aborted) {
      throw new WebSearchError("The search did not finish in time.", 504, "upstream_error");
    }
    console.error("[WebSearch] Deni AI API could not be reached:", error);
    throw new WebSearchError("The search service could not be reached.", 502, "upstream_error");
  }

  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    console.error(`[WebSearch] Deni AI API answered ${response.status}: ${detail.slice(0, 500)}`);
    throw response.status === 503
      ? new WebSearchError("Web search is not available on this server.", 503, "search_unavailable")
      : new WebSearchError("The search failed. Try again in a moment.", 502, "upstream_error");
  }

  const payload: unknown = await response.json().catch(() => null);
  const results = isRecord(payload) && Array.isArray(payload.results) ? payload.results : null;
  const usage = isRecord(payload) && isRecord(payload.usage) ? payload.usage : null;
  const costMicros = usage?.cost_micros;
  if (
    !results ||
    typeof costMicros !== "number" ||
    !Number.isFinite(costMicros) ||
    costMicros < 0
  ) {
    console.error("[WebSearch] Deni AI API sent a search response that could not be read");
    throw new WebSearchError("The search failed. Try again in a moment.", 502, "upstream_error");
  }
  return {
    results: results.flatMap((entry): WebSearchResult[] =>
      isRecord(entry) && typeof entry.url === "string"
        ? [
            {
              title: typeof entry.title === "string" ? entry.title : "",
              url: entry.url,
              published_date:
                typeof entry.published_date === "string" ? entry.published_date : null,
              text: typeof entry.text === "string" ? entry.text : "",
            },
          ]
        : [],
    ),
    costMicros,
  };
}
