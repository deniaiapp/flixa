import { describe, expect, it } from "vitest";
import { clampSplitShare, splitShareAt } from "./SplitHandle";

describe("splitShareAt", () => {
  it("is the side pane's share of the panes, measured from their right end", () => {
    // Panes from x=200 to x=1200.
    expect(splitShareAt(700, 200, 1_000)).toBe(50);
    expect(splitShareAt(800, 200, 1_000)).toBe(40);
    expect(splitShareAt(600, 200, 1_000)).toBe(60);
  });

  it("stops before either pane gets too narrow", () => {
    expect(splitShareAt(1_190, 200, 1_000)).toBe(25);
    expect(splitShareAt(210, 200, 1_000)).toBe(75);
  });

  it("is half and half when there is nothing to measure", () => {
    expect(splitShareAt(100, 0, 0)).toBe(50);
  });
});

describe("clampSplitShare", () => {
  it("reads a saved share that is not a number as half and half", () => {
    expect(clampSplitShare(Number.NaN)).toBe(50);
    expect(clampSplitShare(90)).toBe(75);
    expect(clampSplitShare(33.3)).toBe(33.3);
  });
});
