import { describe, expect, it } from "vitest";
import { sortEfforts } from "./efforts";

describe("sortEfforts", () => {
  it("orders levels from fastest to smartest, whatever order the provider sends", () => {
    expect(sortEfforts(["medium", "xhigh", "low", "high"])).toEqual([
      "low",
      "medium",
      "high",
      "xhigh",
    ]);
    expect(sortEfforts(["max", "minimal", "none"])).toEqual(["none", "minimal", "max"]);
  });

  it("keeps unknown names in their order after the known ones", () => {
    expect(sortEfforts(["turbo", "high", "deep", "low"])).toEqual(["low", "high", "turbo", "deep"]);
  });

  it("drops duplicates", () => {
    expect(sortEfforts(["low", "low", "high"])).toEqual(["low", "high"]);
  });
});
