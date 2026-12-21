import type { ReasoningEffort } from "./types";
import { getUsageTierMultiplier, isPremiumUsageTier, type UsageTier } from "./usage-tiers";

export interface ModelDefinition {
  id: string;
  label: string;
  description: string;
  tags: string[];
  /** Reasoning effort values supported by the upstream provider. */
  efforts: ReasoningEffort[];
  /** Maximum number of tokens available in one model request. */
  contextWindow?: number;
  /** Maximum number of tokens the model can generate in one request. */
  maxOutputTokens?: number;
  /**
   * The model takes images in its input. From Deni AI API's catalog (`capabilities.vision`
   * in its `packages/shared/src/pricing.ts`): keep the two in step.
   */
  images: boolean;
  /**
   * Usage tier (see USAGE_TIER_MULTIPLIERS): each token counts as the tier's
   * multiplier toward the quota. Tier 4 and above are premium models.
   */
  usageTier: UsageTier;
  /** Overrides usageTier for free-plan users only. */
  freeTierUsageTier?: UsageTier;
  /**
   * OpenAI 1M-context models charge more once the prompt exceeds this
   * threshold (prompt/input tokens). Applied on top of the usage tier.
   */
  longContextThreshold?: number;
  /** Multiplier applied when prompt tokens exceed longContextThreshold. */
  longContextUsageMultiplier?: number;
  tier: "free" | "plus" | "pro";
}

/** A user's plan tier: the model tiers plus Go, which unlocks only free-tier models. */
export type PlanTier = ModelDefinition["tier"] | "go";

/** Long-context surcharge for OpenAI 1M-context models (prompts > 272K tokens). */
const OPENAI_1M_LONG_CONTEXT = {
  longContextThreshold: 272_000,
  longContextUsageMultiplier: 2,
} as const;

/** GPT-6 / GPT-5.6 context and output limits. */
const OPENAI_1M_CONTEXT = {
  contextWindow: 1_050_000,
  maxOutputTokens: 128_000,
} as const;

const OPENAI_GPT_6_EFFORTS: ReasoningEffort[] = ["low", "medium", "high", "xhigh", "max"];
const OPENAI_GPT_5_6_EFFORTS: ReasoningEffort[] = ["none", "low", "medium", "high", "xhigh", "max"];

/** DeepSeek's thinking efforts; its API maps the other values onto these. */
const DEEPSEEK_EFFORTS: ReasoningEffort[] = ["low", "high", "max"];

const ANTHROPIC_FABLE_OPUS_EFFORTS: ReasoningEffort[] = ["low", "medium", "high", "xhigh", "max"];
const ANTHROPIC_SONNET_EFFORTS: ReasoningEffort[] = ["low", "medium", "high", "xhigh", "max"];
const ANTHROPIC_HAIKU_5_5_EFFORTS: ReasoningEffort[] = ["low", "medium", "high", "xhigh", "max"];

interface AnthropicCapabilityFlag {
  supported: boolean;
}

interface AnthropicCapabilities {
  batch: AnthropicCapabilityFlag;
  citations: AnthropicCapabilityFlag;
  code_execution: AnthropicCapabilityFlag;
  context_management: AnthropicCapabilityFlag & {
    clear_tool_uses_20250919: AnthropicCapabilityFlag;
    clear_thinking_20251015: AnthropicCapabilityFlag;
    compact_20260112: AnthropicCapabilityFlag;
  };
  effort: AnthropicCapabilityFlag & {
    low: AnthropicCapabilityFlag;
    medium: AnthropicCapabilityFlag;
    high: AnthropicCapabilityFlag;
    xhigh?: AnthropicCapabilityFlag;
    max: AnthropicCapabilityFlag;
  };
  image_input: AnthropicCapabilityFlag;
  pdf_input: AnthropicCapabilityFlag;
  structured_outputs: AnthropicCapabilityFlag;
  thinking: AnthropicCapabilityFlag & {
    types: {
      enabled: AnthropicCapabilityFlag;
      adaptive: AnthropicCapabilityFlag;
    };
  };
}

export interface AnthropicModelDefinition {
  type: "model";
  id: string;
  display_name: string;
  created_at: string;
  max_input_tokens: number;
  max_tokens: number;
  capabilities: AnthropicCapabilities;
}

// Usage tiers follow API cost (see USAGE_TIER_MULTIPLIERS): a model breaks even at a
// multiplier of twice its standard input price per 1M tokens, and takes the tier at or
// just under that value: up to $0.50 = Tier 1 (1x), $1 = Tier 2 (2x), $2 = Tier 3 (4x),
// $4 = Tier 4 (8x), $8 = Tier 5 (16x). Chat and Flixa use the same tier for a model.
// Only the current model of each line is offered, and next to it the model it follows
// where that one is still asked for: GPT-6.2 Astra, Claude Opus 5.5 and Claude Sonnet 5.5.
// Rates checked 2026-11-25 against:
// https://developers.openai.com/api/docs/pricing
// https://platform.claude.com/docs/en/about-claude/pricing
// https://api-docs.deepseek.com/quick_start/pricing (checked 2026-12-01)
export const MODEL_DEFINITIONS: ModelDefinition[] = [
  // GPT-6.3 Astra, GPT-6.2 Astra / Sol and GPT-6.1 Terra standard rates (GPT-6.3 Astra
  // verified 2026-12-12, the others 2026-11-25): both Astra models $8 / $40, Sol $2 / $10,
  // Terra $1 / $5 per 1M input / output tokens, with the 272K long-context band. The Astra
  // models and Sol reject `reasoning.effort: "none"`; Terra accepts it. The Astra models
  // are Tier 5, Sol Tier 3, Terra Tier 2.
  // Deni AI API serves all of them through the Lolipop gateway.
  // https://developers.openai.com/api/docs/pricing
  // https://developers.openai.com/api/docs/models
  // https://developers.openai.com/api/docs/models/gpt-6.3-astra
  {
    id: "openai/gpt-6.3-astra",
    usageTier: 5,
    label: "GPT-6.3 Astra",
    description: "OpenAI's flagship for the hardest work.",
    tags: ["general", "reasoning", "agentic", "long-context"],
    efforts: OPENAI_GPT_6_EFFORTS,
    ...OPENAI_1M_CONTEXT,
    ...OPENAI_1M_LONG_CONTEXT,
    images: true,
    tier: "plus",
  },
  {
    id: "openai/gpt-6.2-astra",
    usageTier: 5,
    label: "GPT-6.2 Astra",
    description: "OpenAI's flagship before GPT-6.3 Astra.",
    tags: ["general", "reasoning", "agentic", "long-context"],
    efforts: OPENAI_GPT_6_EFFORTS,
    ...OPENAI_1M_CONTEXT,
    ...OPENAI_1M_LONG_CONTEXT,
    images: true,
    tier: "plus",
  },
  {
    id: "openai/gpt-6.2-sol",
    usageTier: 3,
    label: "GPT-6.2 Sol",
    description: "Strong reasoning and coding at lower cost.",
    tags: ["general", "reasoning", "coding", "agentic", "codex", "long-context"],
    efforts: OPENAI_GPT_6_EFFORTS,
    ...OPENAI_1M_CONTEXT,
    ...OPENAI_1M_LONG_CONTEXT,
    images: true,
    tier: "plus",
  },
  {
    id: "openai/gpt-6.1-terra",
    usageTier: 2,
    label: "GPT-6.1 Terra",
    description: "Balanced for everyday coding and agents.",
    tags: ["general", "reasoning", "coding", "agentic", "long-context"],
    efforts: OPENAI_GPT_5_6_EFFORTS,
    ...OPENAI_1M_CONTEXT,
    ...OPENAI_1M_LONG_CONTEXT,
    images: true,
    tier: "free",
  },
  {
    id: "openai/gpt-6-luna",
    usageTier: 1,
    label: "GPT-6 Luna",
    description: "Fast and low-cost for quick tasks.",
    tags: ["general", "reasoning", "fast", "lightweight", "codex", "long-context"],
    efforts: OPENAI_GPT_5_6_EFFORTS,
    ...OPENAI_1M_CONTEXT,
    ...OPENAI_1M_LONG_CONTEXT,
    images: true,
    tier: "free",
  },
  // DeepSeek V4.1 Flash standard (peak) rates verified 2026-12-01: $0.30 / 1M input and
  // $1.20 / 1M output tokens (half of that off-peak); 1M context, up to 384K output.
  // Tier 2 (2x), above what the price alone gives: Tier 1 was a campaign rate (until
  // 2026-12-11).
  // Deni AI API serves it through the Lolipop gateway, on the OpenAI-style endpoints.
  // https://api-docs.deepseek.com/quick_start/pricing
  // https://api-docs.deepseek.com/guides/thinking_mode
  {
    id: "deepseek/deepseek-v4.1-flash",
    usageTier: 2,
    label: "DeepSeek V4.1 Flash",
    description: "DeepSeek's fast, low-cost reasoning model.",
    tags: ["general", "reasoning", "fast", "lightweight", "long-context"],
    efforts: DEEPSEEK_EFFORTS,
    contextWindow: 1_000_000,
    maxOutputTokens: 384_000,
    images: true,
    tier: "free",
  },
  // Claude Haiku 5.5 standard rates verified 2026-10-07:
  // $0.10 / 1M input and $0.50 / 1M output for prompts up to 100K tokens
  // ($0.50 / $2.50 above 100K). Both bands stay under the $5 mean-price tier.
  // https://platform.claude.com/docs/en/models/haiku-5-5/overview
  // https://platform.claude.com/docs/en/about-claude/pricing
  {
    id: "anthropic/claude-haiku-5.5",
    usageTier: 1,
    label: "Claude Haiku 5.5",
    description: "Anthropic's fastest, for quick tasks.",
    tags: ["fast", "lightweight", "long-context"],
    efforts: ANTHROPIC_HAIKU_5_5_EFFORTS,
    contextWindow: 1_000_000,
    maxOutputTokens: 128_000,
    images: true,
    tier: "free",
  },
  // Claude Sonnet 5.6 and Claude Sonnet 5.5 standard rates verified 2026-12-21: both
  // $2 / 1M input tokens and $10 / 1M output tokens, 1M context, 128K output. Tier 3.
  // Claude Sonnet 5.6 always thinks (adaptive only) and its default effort is `medium`.
  // https://platform.claude.com/docs/en/models/sonnet-5-6/overview
  // https://platform.claude.com/docs/en/models/sonnet-5-5/overview
  // https://platform.claude.com/docs/en/about-claude/pricing
  {
    id: "anthropic/claude-sonnet-5.6",
    usageTier: 3,
    label: "Claude Sonnet 5.6",
    description: "Balanced for everyday coding and agents.",
    tags: ["balanced", "coding", "agentic", "long-context"],
    efforts: ANTHROPIC_SONNET_EFFORTS,
    contextWindow: 1_000_000,
    maxOutputTokens: 128_000,
    images: true,
    tier: "free",
  },
  {
    id: "anthropic/claude-sonnet-5.5",
    usageTier: 3,
    label: "Claude Sonnet 5.5",
    description: "Anthropic's balanced model before Claude Sonnet 5.6.",
    tags: ["balanced", "coding", "agentic", "long-context"],
    efforts: ANTHROPIC_SONNET_EFFORTS,
    contextWindow: 1_000_000,
    maxOutputTokens: 128_000,
    images: true,
    tier: "free",
  },
  // Claude Fable 5.2 standard rates verified 2026-11-09:
  // $8 / 1M input tokens and $40 / 1M output tokens.
  // https://platform.claude.com/docs/en/about-claude/pricing
  {
    id: "anthropic/claude-fable-5.2",
    usageTier: 5,
    label: "Claude Fable 5.2",
    description: "Anthropic's most capable, for long tasks.",
    tags: ["powerful", "coding", "agentic", "long-context"],
    efforts: ANTHROPIC_FABLE_OPUS_EFFORTS,
    contextWindow: 1_000_000,
    maxOutputTokens: 128_000,
    images: true,
    tier: "plus",
  },
  // Claude Opus 5.6 and Claude Opus 5.5 standard rates verified 2026-12-21: both
  // $4 / 1M input tokens and $20 / 1M output tokens, 1M context, 128K output. Tier 4.
  // Claude Opus 5.6's default effort is `medium`, and Anthropic serves it only to
  // organizations with 30-day data retention.
  // https://platform.claude.com/docs/en/models/opus-5-6/overview
  // https://platform.claude.com/docs/en/about-claude/pricing
  {
    id: "anthropic/claude-opus-5.6",
    usageTier: 4,
    label: "Claude Opus 5.6",
    description: "Powerful for demanding coding and agents.",
    tags: ["powerful", "agentic"],
    efforts: ANTHROPIC_FABLE_OPUS_EFFORTS,
    contextWindow: 1_000_000,
    maxOutputTokens: 128_000,
    images: true,
    tier: "plus",
  },
  {
    id: "anthropic/claude-opus-5.5",
    usageTier: 4,
    label: "Claude Opus 5.5",
    description: "Anthropic's Opus before Claude Opus 5.6.",
    tags: ["powerful", "agentic"],
    efforts: ANTHROPIC_FABLE_OPUS_EFFORTS,
    contextWindow: 1_000_000,
    maxOutputTokens: 128_000,
    images: true,
    tier: "plus",
  },
];

export const DEFAULT_MODEL = "openai/gpt-6-luna";
/** Usage tier of models that are not registered (Tier 3, 4x). */
export const DEFAULT_USAGE_TIER: UsageTier = 3;

/** Model definitions as exposed to clients; flags the default model. */
/** Premium models: Tier 4 and above. */
export function isPremiumModelDefinition(model: ModelDefinition | undefined): boolean {
  return isPremiumUsageTier(model?.usageTier);
}

/** End of the v8 launch promotions: the last day they apply is 2026-12-01 (JST). */
const V8_LAUNCH_ENDS_AT = new Date("2026-12-02T00:00:00+09:00");

/**
 * Limited-time usage discounts on top of a model's tier, mirroring Deni AI v8's
 * `USAGE_PROMOTIONS` (packages/ai): through 2026-12-01 (JST), Claude Opus 5.5 counts
 * half (50% off) and Claude Fable 5.2 three quarters (25% off) toward the pool.
 */
export const USAGE_PROMOTIONS: ReadonlyArray<{
  id: string;
  models: readonly string[];
  /** Weight of the models' tokens while it runs: 0.5 counts them at half. */
  factor: number;
  /** First moment the promotion no longer applies. */
  endsAt: Date;
}> = [
  {
    id: "v8-launch-claude-opus",
    models: ["anthropic/claude-opus-5.5"],
    factor: 0.5,
    endsAt: V8_LAUNCH_ENDS_AT,
  },
  {
    id: "v8-launch-claude-fable",
    models: ["anthropic/claude-fable-5.2"],
    factor: 0.75,
    endsAt: V8_LAUNCH_ENDS_AT,
  },
];

/** The usage weight of a running promotion for a model (aliases resolved), else 1. */
export function getUsagePromotionFactor(modelId: string, now: Date = new Date()): number {
  const resolvedModelId = resolveAvailableModelId(modelId);
  const promotion = USAGE_PROMOTIONS.find(
    (entry) => entry.models.includes(resolvedModelId) && now < entry.endsAt,
  );
  return promotion?.factor ?? 1;
}

/**
 * Model definitions as exposed to clients; flags the default model. `premium`
 * and `tokenUsageMultiplier` are derived from the usage tier (with any running
 * usage promotion) and kept for clients that predate usage tiers.
 */
export function listModelDefinitions(): Array<
  ModelDefinition & { default: boolean; premium: boolean; tokenUsageMultiplier: number }
> {
  return MODEL_DEFINITIONS.map((model) => ({
    ...model,
    premium: isPremiumModelDefinition(model),
    tokenUsageMultiplier:
      getUsageTierMultiplier(model.usageTier) * getUsagePromotionFactor(model.id),
    default: model.id === DEFAULT_MODEL,
  }));
}

/**
 * OpenAI's unsuffixed `gpt-5.6` alias is the Sol tier. Resolve it before the
 * provider check so Codex requests get the registered 1M-context metadata and
 * the upstream model id remains deterministic.
 */
const MODEL_ALIASES: ReadonlyMap<string, string> = new Map([
  ["gpt-5.6", "openai/gpt-5.6-sol"],
  ["openai/gpt-5.6", "openai/gpt-5.6-sol"],
  ["claude-fable-5-2", "anthropic/claude-fable-5.2"],
  ["anthropic/claude-fable-5-2", "anthropic/claude-fable-5.2"],
  ["claude-opus-5-6", "anthropic/claude-opus-5.6"],
  ["anthropic/claude-opus-5-6", "anthropic/claude-opus-5.6"],
  ["claude-opus-5-5", "anthropic/claude-opus-5.5"],
  ["anthropic/claude-opus-5-5", "anthropic/claude-opus-5.5"],
  ["claude-sonnet-5-6", "anthropic/claude-sonnet-5.6"],
  ["anthropic/claude-sonnet-5-6", "anthropic/claude-sonnet-5.6"],
  ["claude-sonnet-5-5", "anthropic/claude-sonnet-5.5"],
  ["anthropic/claude-sonnet-5-5", "anthropic/claude-sonnet-5.5"],
  ["claude-haiku-5-5", "anthropic/claude-haiku-5.5"],
  ["anthropic/claude-haiku-5-5", "anthropic/claude-haiku-5.5"],
]);

function stripModelProvider(modelId: string): string {
  const slashIndex = modelId.indexOf("/");
  return slashIndex === -1 ? modelId : modelId.slice(slashIndex + 1);
}

export function resolveAvailableModelId(modelId: string): string {
  if (!modelId) {
    return modelId;
  }

  const alias = MODEL_ALIASES.get(modelId.toLowerCase());
  if (alias) {
    return alias;
  }

  const exactMatch = MODEL_DEFINITIONS.find((model) => model.id === modelId);
  if (exactMatch) {
    return exactMatch.id;
  }

  if (modelId.includes("/")) {
    return modelId;
  }

  const matchedModels = MODEL_DEFINITIONS.filter(
    (model) => stripModelProvider(model.id) === modelId,
  );

  if (matchedModels.length === 1) {
    return matchedModels[0].id;
  }

  if (modelId.toLowerCase().includes("gpt")) {
    return `openai/${modelId}`;
  }

  return modelId;
}

const ANTHROPIC_FULL_CAPABILITIES: AnthropicCapabilities = {
  batch: { supported: true },
  citations: { supported: true },
  code_execution: { supported: true },
  context_management: {
    supported: true,
    clear_tool_uses_20250919: { supported: true },
    clear_thinking_20251015: { supported: true },
    compact_20260112: { supported: true },
  },
  effort: {
    supported: true,
    low: { supported: true },
    medium: { supported: true },
    high: { supported: true },
    max: { supported: true },
  },
  image_input: { supported: true },
  pdf_input: { supported: true },
  structured_outputs: { supported: true },
  thinking: {
    supported: true,
    types: {
      enabled: { supported: true },
      adaptive: { supported: true },
    },
  },
};

const ANTHROPIC_SONNET_5_5_CAPABILITIES: AnthropicCapabilities = {
  ...ANTHROPIC_FULL_CAPABILITIES,
  effort: {
    ...ANTHROPIC_FULL_CAPABILITIES.effort,
    xhigh: { supported: true },
  },
};

/**
 * Claude Fable 5.2, Claude Opus 5.6 and Claude Sonnet 5.6: thinking is always on
 * (`enabled` with a budget is rejected; adaptive only) and effort goes up to xhigh / max.
 */
const ANTHROPIC_ADAPTIVE_ONLY_CAPABILITIES: AnthropicCapabilities = {
  ...ANTHROPIC_SONNET_5_5_CAPABILITIES,
  thinking: {
    supported: true,
    types: {
      enabled: { supported: false },
      adaptive: { supported: true },
    },
  },
};

export const ANTHROPIC_MODEL_DEFINITIONS: AnthropicModelDefinition[] = [
  {
    type: "model",
    id: "claude-fable-5-2",
    display_name: "Claude Fable 5.2",
    created_at: "2026-11-09T00:00:00Z",
    max_input_tokens: 1000000,
    max_tokens: 128000,
    capabilities: ANTHROPIC_ADAPTIVE_ONLY_CAPABILITIES,
  },
  {
    type: "model",
    id: "claude-opus-5-6",
    display_name: "Claude Opus 5.6",
    created_at: "2026-12-21T00:00:00Z",
    max_input_tokens: 1000000,
    max_tokens: 128000,
    capabilities: ANTHROPIC_ADAPTIVE_ONLY_CAPABILITIES,
  },
  {
    type: "model",
    id: "claude-sonnet-5-6",
    display_name: "Claude Sonnet 5.6",
    created_at: "2026-12-21T00:00:00Z",
    max_input_tokens: 1000000,
    max_tokens: 128000,
    capabilities: ANTHROPIC_ADAPTIVE_ONLY_CAPABILITIES,
  },
  {
    type: "model",
    id: "claude-sonnet-5-5",
    display_name: "Claude Sonnet 5.5",
    created_at: "2026-09-28T00:00:00Z",
    max_input_tokens: 1000000,
    max_tokens: 128000,
    capabilities: ANTHROPIC_SONNET_5_5_CAPABILITIES,
  },
  {
    type: "model",
    id: "claude-haiku-5-5",
    display_name: "Claude Haiku 5.5",
    created_at: "2026-10-07T00:00:00Z",
    max_input_tokens: 1000000,
    max_tokens: 128000,
    capabilities: ANTHROPIC_SONNET_5_5_CAPABILITIES,
  },
  {
    type: "model",
    id: "claude-sonnet-4.6",
    display_name: "Claude Sonnet 4.6",
    created_at: "2026-02-17T00:00:00Z",
    max_input_tokens: 1000000,
    max_tokens: 128000,
    capabilities: ANTHROPIC_FULL_CAPABILITIES,
  },
  {
    type: "model",
    id: "claude-haiku-4.5",
    display_name: "Claude Haiku 4.5",
    created_at: "2025-10-15T00:00:00Z",
    max_input_tokens: 200000,
    max_tokens: 64000,
    capabilities: {
      batch: { supported: true },
      citations: { supported: true },
      code_execution: { supported: false },
      context_management: {
        supported: true,
        clear_tool_uses_20250919: { supported: true },
        clear_thinking_20251015: { supported: true },
        compact_20260112: { supported: false },
      },
      effort: {
        supported: false,
        low: { supported: false },
        medium: { supported: false },
        high: { supported: false },
        max: { supported: false },
      },
      image_input: { supported: true },
      pdf_input: { supported: true },
      structured_outputs: { supported: true },
      thinking: {
        supported: true,
        types: {
          enabled: { supported: true },
          adaptive: { supported: false },
        },
      },
    },
  },
];

export function getModelDefinition(modelId: string): ModelDefinition | undefined {
  const resolvedModelId = resolveAvailableModelId(modelId);
  return MODEL_DEFINITIONS.find((m) => m.id === resolvedModelId);
}

export function getModelContextWindow(modelId: string): number | undefined {
  return getModelDefinition(modelId)?.contextWindow;
}

function numField(record: Record<string, unknown>, ...keys: string[]): number | null {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "number" && Number.isFinite(value)) {
      return value;
    }
  }
  return null;
}

/**
 * Prompt/context size for long-context threshold checks.
 * - OpenAI-style: `prompt_tokens` already includes cached tokens.
 * - Anthropic-style: `input_tokens` excludes cache tokens; add them back.
 */
function getPromptTokenCount(usage: unknown): number | null {
  if (!usage || typeof usage !== "object") {
    return null;
  }

  const record = usage as Record<string, unknown>;
  const cacheRead = numField(record, "cache_read_input_tokens", "cacheReadInputTokens");
  const cacheWrite = numField(record, "cache_creation_input_tokens", "cacheCreationInputTokens");

  // Prefer OpenAI prompt_tokens when present (includes cached subset).
  const openaiPrompt = numField(record, "prompt_tokens", "promptTokens");
  if (openaiPrompt !== null) {
    return openaiPrompt;
  }

  const inputTokens = numField(record, "input_tokens", "inputTokens");
  if (inputTokens === null && cacheRead === null && cacheWrite === null) {
    return null;
  }

  // Anthropic-style: sum input + cache tokens for total context size.
  return (inputTokens ?? 0) + (cacheRead ?? 0) + (cacheWrite ?? 0);
}

/**
 * Base per-model usage multiplier, with any running usage promotion (ignores
 * long-context surcharge).
 */
export function getModelTokenUsageMultiplier(
  modelId: string,
  tier?: PlanTier,
  now: Date = new Date(),
): number {
  const definition = getModelDefinition(modelId);
  const usageTier =
    (tier === "free" ? definition?.freeTierUsageTier : undefined) ??
    definition?.usageTier ??
    DEFAULT_USAGE_TIER;
  return getUsageTierMultiplier(usageTier) * getUsagePromotionFactor(modelId, now);
}

/**
 * Long-context surcharge for OpenAI 1M models (and any model that defines
 * longContextThreshold / longContextUsageMultiplier).
 * Returns 1 when the prompt is within the short-context band or the model
 * has no long-context pricing.
 */
export function getLongContextUsageMultiplier(modelId: string, usage: unknown): number {
  const def = getModelDefinition(modelId);
  const threshold = def?.longContextThreshold;
  const longMultiplier = def?.longContextUsageMultiplier;

  if (
    threshold === undefined ||
    longMultiplier === undefined ||
    !Number.isFinite(threshold) ||
    !Number.isFinite(longMultiplier) ||
    longMultiplier <= 0
  ) {
    return 1;
  }

  const promptTokens = getPromptTokenCount(usage);
  if (promptTokens === null || promptTokens <= threshold) {
    return 1;
  }

  return longMultiplier;
}

/**
 * Combined multiplier: base model rate × long-context surcharge (if any).
 */
export function getEffectiveTokenUsageMultiplier(
  modelId: string,
  usage?: unknown,
  tier?: PlanTier,
): number {
  const base = getModelTokenUsageMultiplier(modelId, tier);
  if (usage === undefined) {
    return base;
  }
  return base * getLongContextUsageMultiplier(modelId, usage);
}
