import { describe, expect, it } from "vitest";
import { splitArgs } from "./args";

describe("splitArgs", () => {
  it("splits on whitespace and keeps quoted parts together", () => {
    expect(splitArgs(`--acp  --model "gemini pro" 'a b' c`)).toEqual([
      "--acp",
      "--model",
      "gemini pro",
      "a b",
      "c",
    ]);
  });

  it("returns no arguments for an empty string", () => {
    expect(splitArgs("   ")).toEqual([]);
  });
});
