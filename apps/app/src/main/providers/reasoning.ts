import type { ApiProviderId } from "../../shared/types";

/**
 * Whether a model of an API-key provider takes a reasoning effort.
 *
 * `listed` reads the answer from the provider's own model list, where the list says;
 * `guess` goes by the model's id, for lists that do not say and for the fallback models.
 * Both return undefined when they cannot tell; such a model is treated as not reasoning
 * until the user says otherwise (`Settings.reasoningModels`).
 */
interface ReasoningRule {
  listed?: (entry: Record<string, unknown>) => boolean | undefined;
  guess: (id: string) => boolean | undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** `{ supported: boolean }` under a capability name, as Anthropic's model list reports it. */
function capability(entry: Record<string, unknown>, name: string): boolean | undefined {
  const capabilities = entry["capabilities"];
  const value = isRecord(capabilities) ? capabilities[name] : undefined;
  if (typeof value === "boolean") {
    return value;
  }
  return isRecord(value) && typeof value["supported"] === "boolean"
    ? value["supported"]
    : undefined;
}

const RULES: Readonly<Record<ApiProviderId, ReasoningRule>> = {
  anthropic: {
    listed: (entry) => capability(entry, "effort") ?? capability(entry, "thinking"),
    // Extended thinking came with Claude 3.7; every model since has it.
    guess: (id) =>
      id.startsWith("claude-")
        ? !/^claude-(2|instant|3-(opus|sonnet|haiku)|3-5)/.test(id)
        : undefined,
  },
  openai: {
    // The list names models and nothing else. The o-series, GPT-5 and later, and Codex
    // models reason; the `-chat` variants and everything before GPT-5 do not.
    guess: (id) => {
      if (/^gpt-(3|4)/.test(id) || /-chat(-|$)/.test(id)) {
        return false;
      }
      return /^(o\d|gpt-\d|codex)/.test(id) ? true : undefined;
    },
  },
  google: {
    listed: (entry) => (typeof entry["thinking"] === "boolean" ? entry["thinking"] : undefined),
    // Thinking came with Gemini 2.5.
    guess: (id) => {
      const version = /^gemini-(\d+(?:\.\d+)?)/.exec(id)?.[1];
      return version === undefined ? undefined : Number(version) >= 2.5;
    },
  },
  openrouter: {
    listed: (entry) =>
      Array.isArray(entry["supported_parameters"])
        ? entry["supported_parameters"].includes("reasoning")
        : undefined,
    guess: () => undefined,
  },
  // Any server, any model: only the user knows.
  "openai-compatible": { guess: () => undefined },
};

/**
 * Whether the model reasons, as far as the provider's list entry (when there is one) and
 * the model's id can tell. Undefined when neither says.
 */
export function detectReasoning(
  provider: ApiProviderId,
  id: string,
  entry?: unknown,
): boolean | undefined {
  const rule = RULES[provider];
  return (isRecord(entry) ? rule.listed?.(entry) : undefined) ?? rule.guess(id);
}
