import { describe, expect, it } from "vitest";
import { claudeContextParts, codexContextParts } from "./context-parts";

describe("claudeContextParts", () => {
  it("keeps what takes room and what is kept free, under this app's names", () => {
    const parts = claudeContextParts({
      categories: [
        { id: "system_tools", name: "System tools", tokens: 7_357, kind: "used" },
        {
          id: "system_tools_deferred",
          name: "System tools (deferred)",
          tokens: 11_715,
          kind: "deferred",
        },
        { id: "skills", name: "Skills", tokens: 2_830, kind: "used" },
        { id: "messages", name: "Messages", tokens: 5_524, kind: "used" },
        { id: "something_new", name: "Something new", tokens: 10, kind: "used" },
        { id: "autocompact_buffer", name: "Autocompact buffer", tokens: 33_000, kind: "buffer" },
        { id: "free_space", name: "Free space", tokens: 951_289, kind: "free" },
      ],
    });
    expect(parts).toEqual([
      { label: "Tool definitions", tokens: 7_357 },
      { label: "Skills", tokens: 2_830 },
      { label: "Messages", tokens: 5_524 },
      { label: "Something new", tokens: 10 },
      { label: "Kept free for summarizing", tokens: 33_000, reserved: true },
    ]);
    expect(claudeContextParts(undefined)).toEqual([]);
  });
});

describe("codexContextParts", () => {
  it("splits the last request by kind of token", () => {
    expect(
      codexContextParts({
        inputTokens: 50_000,
        cachedInputTokens: 45_000,
        outputTokens: 1_200,
        reasoningOutputTokens: 800,
        totalTokens: 51_200,
      }),
    ).toEqual([
      { label: "Earlier conversation (cached)", tokens: 45_000 },
      { label: "New since the last request", tokens: 5_000 },
      { label: "Reasoning", tokens: 800 },
      { label: "Reply and tool calls", tokens: 400 },
    ]);
    expect(codexContextParts({ inputTokens: 10 })).toEqual([
      { label: "New since the last request", tokens: 10 },
    ]);
  });
});
