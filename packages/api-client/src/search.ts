import { isRecord } from "./errors";
import { requestJson, type FlixaRequestOptions } from "./http";
import { resolveFlixaBaseUrl } from "./urls";

/** A page found by `searchWeb`, with the text of the page. */
export interface WebSearchResult {
  title: string;
  url: string;
  /** ISO date the page was published, when the search engine knows it. */
  publishedDate: string | null;
  text: string;
}

export interface WebSearchResponse {
  results: WebSearchResult[];
  /** What the search took from the usage pool, in usage units (0 when not reported). */
  usageUnits: number;
}

export interface SearchWebOptions extends FlixaRequestOptions {
  apiKey: string;
  /** Flixa agent base URL override (`…/v1/agent`). */
  baseUrl?: string;
  query: string;
  /** 1 to 10; the server's default (5) when unset. */
  numResults?: number;
  /** Characters of page text with each result. */
  maxCharacters?: number;
  /** Only results from these domains. Not together with `excludeDomains`. */
  includeDomains?: readonly string[];
  excludeDomains?: readonly string[];
}

/** A search can take a while: the pages are read too. */
const DEFAULT_SEARCH_TIMEOUT_MS = 60_000;

/**
 * Search the web through the Flixa API (`POST /v1/agent/search`). The search is paid
 * from the user's usage pool. Throws `FlixaApiError` when the server refuses it (no usage
 * left, search not available) or the search fails.
 */
export async function searchWeb(options: SearchWebOptions): Promise<WebSearchResponse> {
  const { payload } = await requestJson(
    `${resolveFlixaBaseUrl(options.baseUrl)}/search`,
    {
      method: "POST",
      apiKey: options.apiKey,
      body: {
        query: options.query,
        ...(options.numResults === undefined ? {} : { num_results: options.numResults }),
        ...(options.maxCharacters === undefined ? {} : { max_characters: options.maxCharacters }),
        ...(options.includeDomains?.length ? { include_domains: options.includeDomains } : {}),
        ...(options.excludeDomains?.length ? { exclude_domains: options.excludeDomains } : {}),
      },
    },
    { ...options, timeoutMs: options.timeoutMs ?? DEFAULT_SEARCH_TIMEOUT_MS },
  );
  const record = isRecord(payload) ? payload : {};
  const results = Array.isArray(record["results"]) ? record["results"] : [];
  const usage = isRecord(record["usage"]) ? record["usage"]["units"] : undefined;
  return {
    results: results.flatMap((entry): WebSearchResult[] =>
      isRecord(entry) && typeof entry["url"] === "string"
        ? [
            {
              title: typeof entry["title"] === "string" ? entry["title"] : "",
              url: entry["url"],
              publishedDate:
                typeof entry["published_date"] === "string" ? entry["published_date"] : null,
              text: typeof entry["text"] === "string" ? entry["text"] : "",
            },
          ]
        : [],
    ),
    usageUnits: typeof usage === "number" && Number.isFinite(usage) ? usage : 0,
  };
}
