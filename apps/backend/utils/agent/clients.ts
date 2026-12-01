import OpenAI from "openai";
import type { ClientResult } from "./types";

/**
 * Deni AI API (https://api.deniai.app/v1) is the one upstream of every model. It routes each
 * model on (OpenAI models to their gateway, GPT-6.x Astra / Sol to AgentRouter, Anthropic
 * and Google models to OpenRouter, pinned to Anthropic and failing over to Anthropic's own
 * API), so nothing here knows those upstreams.
 */
export function getDeniApiBaseUrl(): string {
  return (process.env.DENI_AI_API_BASE_URL || "https://api.deniai.app/v1").replace(/\/$/, "");
}

let deniClient: OpenAI | undefined;

// Created on first use so a missing key becomes a request error instead of an import failure.
function getDeniClient(apiKey: string): OpenAI {
  const baseURL = getDeniApiBaseUrl();
  if (deniClient?.apiKey !== apiKey || deniClient.baseURL !== baseURL) {
    deniClient = new OpenAI({
      baseURL,
      apiKey,
      // Deni AI API already retries its upstream on 429/5xx.
      maxRetries: 0,
      // The global fetch at the time of each call (not the one at construction), so a
      // replaced fetch (tests, instrumentation) is the one used.
      fetch: (input, init) => globalThis.fetch(input, init),
    });
  }
  return deniClient;
}

export function isOpenAIModel(model: string): boolean {
  return model.toLowerCase().startsWith("openai/");
}

/**
 * True for the models Deni AI API serves through OpenRouter (Anthropic and Google models):
 * the server tools that reach shared OpenRouter state are refused for them.
 */
export function isOpenRouterRoutedModel(model: string): boolean {
  return !isOpenAIModel(model) && model.includes("/");
}

/** Deni AI API, for every model. An error when the backend has no key for it. */
export function getClient(_model: string): ClientResult {
  const apiKey = process.env.DENI_AI_API_KEY;
  if (!apiKey) {
    return { error: "DENI_AI_API_KEY is required" };
  }
  return { type: "deni", client: getDeniClient(apiKey), providerName: "deni-ai" };
}
