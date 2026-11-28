import { describe, expect, it } from "vitest";
import { detectReasoning } from "./reasoning";

describe("detectReasoning", () => {
  it("reads the provider's own list where it says", () => {
    expect(
      detectReasoning("openrouter", "x/y", { supported_parameters: ["tools", "reasoning"] }),
    ).toBe(true);
    expect(detectReasoning("openrouter", "x/y", { supported_parameters: ["tools"] })).toBe(false);
    expect(detectReasoning("google", "gemini-1.5-pro", { thinking: true })).toBe(true);
    expect(
      detectReasoning("anthropic", "claude-opus-5-5", {
        capabilities: { effort: { supported: false } },
      }),
    ).toBe(false);
  });

  it("goes by the model id when the list does not say", () => {
    expect(detectReasoning("anthropic", "claude-opus-5-5")).toBe(true);
    expect(detectReasoning("anthropic", "claude-3-7-sonnet-latest")).toBe(true);
    expect(detectReasoning("anthropic", "claude-3-5-haiku-latest")).toBe(false);
    expect(detectReasoning("openai", "gpt-5")).toBe(true);
    expect(detectReasoning("openai", "o4-mini")).toBe(true);
    expect(detectReasoning("openai", "gpt-4o")).toBe(false);
    expect(detectReasoning("openai", "gpt-5-chat-latest")).toBe(false);
    expect(detectReasoning("google", "gemini-2.5-pro", {})).toBe(true);
    expect(detectReasoning("google", "gemini-2.0-flash")).toBe(false);
  });

  it("is undefined when nothing tells", () => {
    expect(detectReasoning("openrouter", "x/y", {})).toBeUndefined();
    expect(detectReasoning("openai-compatible", "llama3")).toBeUndefined();
  });
});
