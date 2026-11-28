import { describe, expect, it } from "vitest";
import type { AssistantMessage, ChatMessage, MessageUsage, UserMessage } from "../../shared/types";
import { threadContext } from "./context";

const user: UserMessage = { id: "u", role: "user", text: "Hello", createdAt: 0 };

function reply(usage?: MessageUsage, overrides: Partial<AssistantMessage> = {}): AssistantMessage {
  return {
    id: "a",
    role: "assistant",
    provider: "flixa",
    providerLabel: "Deni AI Flixa",
    model: "openai/gpt-6.2",
    parts: [],
    status: "completed",
    createdAt: 0,
    usage,
    ...overrides,
  };
}

function thread(messages: ChatMessage[], model = "openai/gpt-6.2") {
  return { provider: "flixa" as const, model, messages };
}

describe("threadContext", () => {
  it("is null until a reply reports its context", () => {
    expect(threadContext(thread([]), undefined)).toBeNull();
    expect(threadContext(thread([user, reply({ inputTokens: 10 })]), undefined)).toBeNull();
  });

  it("takes the latest reply's size against the smallest limit known", () => {
    const messages = [
      user,
      reply({ contextTokens: 20_000, contextWindow: 200_000 }),
      user,
      reply({ contextTokens: 50_000, contextWindow: 200_000 }),
    ];
    expect(threadContext(thread(messages), { contextWindow: 1_000_000 })).toEqual({
      tokens: 50_000,
      limit: 200_000,
      percent: 25,
    });
    expect(threadContext(thread(messages), { contextWindow: 100_000 })?.limit).toBe(100_000);
  });

  it("keeps the last known size and window while the next reply has none yet", () => {
    const messages = [
      user,
      reply({ contextTokens: 50_000, contextWindow: 200_000 }),
      user,
      reply(undefined, { status: "running" }),
    ];
    expect(threadContext(thread(messages), undefined)).toMatchObject({
      tokens: 50_000,
      limit: 200_000,
    });
    // The window arrives with the turn's end: the running reply has the size only.
    const next = [...messages.slice(0, 3), reply({ contextTokens: 60_000 }, { status: "running" })];
    expect(threadContext(thread(next), undefined)).toMatchObject({
      tokens: 60_000,
      limit: 200_000,
    });
  });

  it("shows the size alone when no limit is known, and never more than 100%", () => {
    const messages = [user, reply({ contextTokens: 50_000 })];
    expect(threadContext(thread(messages), undefined)).toEqual({ tokens: 50_000 });
    expect(threadContext(thread(messages), { contextWindow: 40_000 })?.percent).toBe(100);
  });

  it("gives estimated parts as shares of the real size, and an agent's counts as they are", () => {
    const estimated = [
      user,
      reply({
        contextTokens: 50_000,
        contextParts: [
          { label: "System prompt", tokens: 1_000 },
          { label: "Tool results", tokens: 3_000 },
        ],
        contextPartsEstimated: true,
      }),
      user,
      // The turn in progress knows the size; the parts are the last turn's.
      reply({ contextTokens: 60_000 }, { status: "running" }),
    ];
    expect(threadContext(thread(estimated), undefined)).toEqual({
      tokens: 60_000,
      parts: [
        { label: "System prompt", tokens: 15_000 },
        { label: "Tool results", tokens: 45_000 },
      ],
      partsEstimated: true,
    });

    const counted = [
      user,
      reply({ contextTokens: 15_711, contextParts: [{ label: "Messages", tokens: 5_524 }] }),
    ];
    expect(threadContext(thread(counted), undefined)?.parts).toEqual([
      { label: "Messages", tokens: 5_524 },
    ]);
  });

  it("does not use another model's window", () => {
    const messages = [user, reply({ contextTokens: 50_000, contextWindow: 200_000 })];
    expect(threadContext(thread(messages, "anthropic/claude-opus-5.5"), undefined)).toEqual({
      tokens: 50_000,
    });
  });

  it("is unknown after the thread changed provider", () => {
    const messages = [
      user,
      reply({ contextTokens: 50_000, contextWindow: 200_000 }, { provider: "codex" }),
    ];
    expect(threadContext(thread(messages), { contextWindow: 1_000_000 })).toBeNull();
  });
});
