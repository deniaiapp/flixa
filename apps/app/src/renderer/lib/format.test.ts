import { describe, expect, it } from "vitest";
import { formatTokens, formatUsageTier, formatUsd, planIncludes } from "./format";

describe("formatTokens", () => {
  it("keeps three significant digits at most", () => {
    expect(formatTokens(950)).toBe("950");
    expect(formatTokens(1_000)).toBe("1K");
    expect(formatTokens(12_340)).toBe("12.3K");
    expect(formatTokens(128_000)).toBe("128K");
    expect(formatTokens(999_900)).toBe("1M");
    expect(formatTokens(1_050_000)).toBe("1.05M");
  });
});

describe("formatUsd", () => {
  it("drops the cents of whole amounts", () => {
    expect(formatUsd(200)).toBe("$200");
    expect(formatUsd(12.3)).toBe("$12.30");
  });
});

describe("formatUsageTier", () => {
  it("shows the tier with its multiplier", () => {
    expect(formatUsageTier({ id: "a", label: "A", usageTier: 3, usageMultiplier: 4 })).toBe(
      "Tier 3 · 4x",
    );
    expect(formatUsageTier({ id: "a", label: "A", usageTier: 1, usageMultiplier: 1 })).toBe(
      "Tier 1 · 1x",
    );
  });

  it("falls back to the multiplier, and to nothing for providers without tiers", () => {
    expect(formatUsageTier({ id: "a", label: "A", usageMultiplier: 2 })).toBe("2x");
    expect(formatUsageTier({ id: "a", label: "A" })).toBeNull();
    expect(formatUsageTier(undefined)).toBeNull();
  });
});

describe("planIncludes", () => {
  it("unlocks plus models on Plus and Pro only", () => {
    expect(planIncludes("free", "free")).toBe(true);
    expect(planIncludes("go", "plus")).toBe(false);
    expect(planIncludes("plus", "plus")).toBe(true);
    expect(planIncludes("pro", "plus")).toBe(true);
    expect(planIncludes("plus", "pro")).toBe(false);
    expect(planIncludes("free", undefined)).toBe(true);
  });
});
