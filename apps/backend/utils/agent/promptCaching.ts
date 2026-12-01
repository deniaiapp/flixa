type PromptCacheTtl = "5m" | "1h";

interface PromptCacheControl {
  type: "ephemeral";
  ttl?: PromptCacheTtl;
}

function getPromptCacheTtl(): PromptCacheTtl {
  return process.env.FLIXA_PROMPT_CACHE_TTL === "1h" ? "1h" : "5m";
}

export function isPromptCachingEnabled(): boolean {
  const value = process.env.FLIXA_PROMPT_CACHE?.toLowerCase();
  return value !== "0" && value !== "false" && value !== "off";
}

export function isClaudeModel(model: string): boolean {
  const normalizedModel = model.toLowerCase();
  return normalizedModel.startsWith("anthropic/") || normalizedModel.includes("claude");
}

export function getPromptCacheControl(): PromptCacheControl | undefined {
  if (!isPromptCachingEnabled()) {
    return undefined;
  }

  const ttl = getPromptCacheTtl();
  return ttl === "1h" ? { type: "ephemeral", ttl } : { type: "ephemeral" };
}

export function applyAutomaticPromptCaching<T extends Record<string, unknown>>(
  requestBody: T,
  model: string,
): T {
  if (!isPromptCachingEnabled()) {
    return requestBody;
  }

  if (isClaudeModel(model)) {
    if (requestBody.cache_control !== undefined) {
      return requestBody;
    }

    const cacheControl = getPromptCacheControl();
    if (!cacheControl) {
      return requestBody;
    }

    return {
      ...requestBody,
      cache_control: cacheControl,
    };
  }

  return requestBody;
}
