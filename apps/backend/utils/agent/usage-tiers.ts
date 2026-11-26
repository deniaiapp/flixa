/**
 * Usage tiers and the quota multiplier of each. Deni AI v8 (deni-ai-new
 * packages/billing/src/usage-tiers.ts) uses the same ladder; keep them in sync.
 *
 * The ladder follows API cost. With the default token weights (input 1, output 5)
 * and 1M units = $0.50, a model breaks even at a multiplier of twice its standard
 * input price per 1M tokens: $0.50 -> 1x, $1 -> 2x, $2 -> 4x, $4 -> 8x, $8 -> 16x.
 */
export const USAGE_TIER_MULTIPLIERS = {
  1: 1,
  2: 2,
  3: 4,
  4: 8,
  5: 16,
} as const;

export type UsageTier = keyof typeof USAGE_TIER_MULTIPLIERS;

/**
 * Older clients get a `premium` flag for this tier and above. Usage itself is no
 * longer split into basic and premium.
 */
export const PREMIUM_USAGE_TIER = 4;

export function getUsageTierMultiplier(tier: UsageTier): number {
  return USAGE_TIER_MULTIPLIERS[tier];
}

export function isPremiumUsageTier(tier: UsageTier | undefined): boolean {
  return (tier ?? 1) >= PREMIUM_USAGE_TIER;
}
