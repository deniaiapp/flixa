import { describe, expect, it } from "vitest";
import { ALL_GROUP, filterModels, groupModels, modelVendor } from "./model-groups";

const MODELS = [
  { id: "openai/gpt-a", label: "GPT A", description: "Flagship" },
  { id: "anthropic/claude-a", label: "Claude A" },
  { id: "x-ai/grok-a", label: "Grok A" },
  { id: "xai/grok-b", label: "Grok B" },
  { id: "openai/gpt-b", label: "GPT B" },
];

describe("modelVendor", () => {
  it("reads the vendor before the slash and merges aliases", () => {
    expect(modelVendor("openai/gpt-a")).toBe("openai");
    expect(modelVendor("x-ai/grok-a")).toBe("xai");
    expect(modelVendor("sonnet")).toBeNull();
  });
});

describe("groupModels", () => {
  it("lists every model first, then one group per vendor in first-seen order", () => {
    const groups = groupModels(MODELS);
    expect(groups.map((group) => [group.id, group.label, group.models.length])).toEqual([
      [ALL_GROUP, "All", 5],
      ["openai", "OpenAI", 2],
      ["anthropic", "Anthropic", 1],
      ["xai", "xAI", 2],
    ]);
  });

  it("keeps a single group for a list from one vendor or without vendors", () => {
    expect(groupModels([{ id: "opus", label: "Opus" }]).map((group) => group.id)).toEqual([
      ALL_GROUP,
    ]);
    expect(groupModels(MODELS.slice(0, 1)).map((group) => group.id)).toEqual([ALL_GROUP]);
  });
});

describe("filterModels", () => {
  it("matches the name, id, vendor, and description", () => {
    expect(filterModels(MODELS, "claude").map((model) => model.id)).toEqual(["anthropic/claude-a"]);
    expect(filterModels(MODELS, "XAI").map((model) => model.id)).toEqual([
      "x-ai/grok-a",
      "xai/grok-b",
    ]);
    expect(filterModels(MODELS, "flagship").map((model) => model.id)).toEqual(["openai/gpt-a"]);
    expect(filterModels(MODELS, "  ")).toHaveLength(5);
  });
});
