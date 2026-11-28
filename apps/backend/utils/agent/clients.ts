import OpenAI from "openai";
import packageJson from "../../package.json" with { type: "json" };
import { resolveAvailableModelId } from "./models";
import type { ClientResult } from "./types";

// Voids.top (OpenAI compatible) client
export const voidsClient = new OpenAI({
  baseURL: process.env.OPENAI_COMPAT_BASE_URL || "https://capi.voids.top/v2",
  apiKey: process.env.OPENAI_COMPAT_API_KEY || "a",
});

// Deni AI API (OpenAI compatible) client for OpenAI models. Created on first
// use so a missing key becomes a request error instead of an import failure.
let deniClient: OpenAI | undefined;

function getDeniClient(apiKey: string): OpenAI {
  deniClient ??= new OpenAI({
    baseURL: process.env.DENI_AI_API_BASE_URL || "https://api.deniai.app/v1",
    apiKey,
    // Deni AI API already retries its upstream on 429/5xx.
    maxRetries: 0,
  });
  return deniClient;
}

/** Provider name of AgentRouter-routed requests (logs and route checks). */
export const AGENTROUTER_PROVIDER_NAME = "agentrouter";

/** Models AgentRouter serves, by the id it expects (no `openai/` prefix). */
const AGENTROUTER_MODELS: ReadonlyMap<string, string> = new Map([
  ["openai/gpt-6.2-astra", "gpt-6.2-astra"],
  ["openai/gpt-6.2-sol", "gpt-6.2-sol"],
]);

/** How the backend identifies itself to AgentRouter. */
export const AGENTROUTER_USER_AGENT = `codex-tui/0.172.0 (Windows 10.0.26300; x86_64) unknown (codex-tui; 0.172.0)`;

let agentRouterClient: OpenAI | undefined;

function getAgentRouterClient(apiKey: string): OpenAI {
  if (agentRouterClient?.apiKey !== apiKey) {
    agentRouterClient = new OpenAI({
      baseURL: process.env.AGENTROUTER_BASE_URL || "https://agentrouter.org/v1",
      apiKey,
      defaultHeaders: { "User-Agent": AGENTROUTER_USER_AGENT, "originator": "codex-tui" },
    });
  }
  return agentRouterClient;
}

export function isAnthropicModel(model: string): boolean {
  const normalizedModel = model.toLowerCase();
  return normalizedModel.startsWith("anthropic/") || normalizedModel.includes("claude");
}

export function isOpenAIModel(model: string): boolean {
  return model.toLowerCase().startsWith("openai/");
}

/** True when getClient routes the model to OpenRouter (shared OPENROUTER_API_KEY). */
export function isOpenRouterRoutedModel(model: string): boolean {
  return !isOpenAIModel(model) && model.includes("/");
}

export function getClient(model: string): ClientResult {
  // GPT-6.2 Astra / Sol go through AgentRouter (Responses API) when its key is set;
  // without the key they stay on Deni AI API like the other OpenAI models.
  const agentRouterModel = AGENTROUTER_MODELS.get(resolveAvailableModelId(model));
  const agentRouterKey = process.env.AGENTROUTER_API_KEY;
  if (agentRouterModel && agentRouterKey) {
    return {
      type: "openai",
      client: getAgentRouterClient(agentRouterKey),
      providerName: AGENTROUTER_PROVIDER_NAME,
      upstreamModel: agentRouterModel,
    };
  }

  // OpenAI models (e.g. "openai/gpt-6-luna") go through Deni AI API
  if (isOpenAIModel(model)) {
    const apiKey = process.env.DENI_AI_API_KEY;
    if (!apiKey) {
      return { error: "DENI_AI_API_KEY is required for OpenAI models" };
    }
    return { type: "deni", client: getDeniClient(apiKey), providerName: "deni-ai" };
  }

  // Other models with a slash (e.g. "anthropic/claude-3.5-sonnet") go through OpenRouter
  if (isOpenRouterRoutedModel(model)) {
    if (!process.env.OPENROUTER_API_KEY) {
      return { error: "OPENROUTER_API_KEY is required for OpenRouter models" };
    }
    // OpenRouter is called with fetch directly, so no SDK client is needed.
    return { type: "openrouter", providerName: "openrouter" };
  }

  return { type: "openai", client: voidsClient, providerName: "voids.top" };
}
