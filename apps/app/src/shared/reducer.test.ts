import { describe, expect, it } from "vitest";
import { applyRunEvent, deriveThreadTitle } from "./reducer";
import type { AssistantMessage, RunEvent } from "./types";

function message(): AssistantMessage {
  return {
    id: "m1",
    role: "assistant",
    provider: "flixa",
    providerLabel: "Deni AI Flixa",
    model: "test",
    parts: [],
    status: "running",
    createdAt: 0,
  };
}

function apply(events: RunEvent[]): AssistantMessage {
  return events.reduce(applyRunEvent, message());
}

describe("applyRunEvent", () => {
  it("merges consecutive text and reasoning deltas", () => {
    const result = apply([
      { type: "reasoning_delta", delta: "Think" },
      { type: "reasoning_delta", delta: "ing" },
      { type: "text_delta", delta: "Hel" },
      { type: "text_delta", delta: "lo" },
    ]);
    expect(result.parts).toEqual([
      { type: "reasoning", text: "Thinking" },
      { type: "text", text: "Hello" },
    ]);
  });

  it("drops empty deltas, so thinking a provider hides leaves no empty part", () => {
    const result = apply([
      { type: "reasoning_delta", delta: "" },
      { type: "tool_started", callId: "c1", name: "Bash", title: "pnpm test" },
      { type: "reasoning_delta", delta: "" },
      { type: "text_delta", delta: "" },
    ]);
    expect(result.parts.map((part) => part.type)).toEqual(["tool"]);
  });

  it("shows a call while it is written, then gives it its final title once", () => {
    const writing = apply([
      { type: "tool_started", callId: "c1", name: "Edit", title: "Edit file", writing: true },
      { type: "tool_started", callId: "c1", name: "Edit", title: "Edit a.ts", writing: true },
    ]);
    expect(writing.parts).toEqual([
      {
        type: "tool",
        callId: "c1",
        name: "Edit",
        title: "Edit a.ts",
        status: "running",
        writing: true,
      },
    ]);

    const started = [
      { type: "tool_started", callId: "c1", name: "Edit", title: "Edit src/a.ts" },
      // A later event for a call that is already complete changes nothing.
      { type: "tool_started", callId: "c1", name: "Edit", title: "c1" },
      { type: "tool_started", callId: "c1", name: "Edit", title: "late", writing: true },
    ] satisfies RunEvent[];
    expect(started.reduce(applyRunEvent, writing).parts).toEqual([
      { type: "tool", callId: "c1", name: "Edit", title: "Edit src/a.ts", status: "running" },
    ]);
  });

  it("tracks a tool call through approval and completion", () => {
    const started = apply([
      { type: "tool_started", callId: "c1", name: "Bash", title: "pnpm test" },
      { type: "tool_started", callId: "c1", name: "Bash", title: "duplicate" },
      { type: "approval_requested", approvalId: "a1", callId: "c1", note: "Run tests" },
    ]);
    expect(started.parts).toEqual([
      {
        type: "tool",
        callId: "c1",
        name: "Bash",
        title: "pnpm test",
        status: "pending_approval",
        note: "Run tests",
        approvalId: "a1",
      },
    ]);

    const finished = [
      { type: "approval_resolved", approvalId: "a1", callId: "c1", approved: true },
      { type: "tool_output", callId: "c1", output: "running" },
      { type: "tool_finished", callId: "c1", status: "done", output: "ok" },
    ] satisfies RunEvent[];
    const result = finished.reduce(applyRunEvent, started);
    expect(result.parts[0]).toMatchObject({ status: "done", output: "ok", approvalId: undefined });
  });

  it("shows the agent's questions with their tool call until they are answered", () => {
    const questions = [
      {
        question: "Which database?",
        header: "Database",
        options: [{ label: "Postgres" }, { label: "SQLite" }],
        multiSelect: false,
      },
    ];
    const asked = apply([
      { type: "tool_started", callId: "c1", name: "AskUserQuestion", title: "Ask: Database" },
      { type: "questions_asked", questionsId: "q1", callId: "c1", questions },
    ]);
    expect(asked.parts[0]).toMatchObject({
      status: "running",
      questions: { id: "q1", items: questions },
    });
    // An answer to questions that are no longer the call's changes nothing.
    expect(
      applyRunEvent(asked, { type: "questions_closed", questionsId: "old", callId: "c1" }).parts[0],
    ).toMatchObject({ questions: { id: "q1" } });
    const closed = applyRunEvent(asked, {
      type: "questions_closed",
      questionsId: "q1",
      callId: "c1",
    });
    expect(closed.parts[0]).toMatchObject({ status: "running", questions: undefined });
    // A run that stops takes its questions with it.
    const stopped = applyRunEvent(asked, { type: "run_finished", status: "cancelled" });
    expect(stopped.parts[0]).toMatchObject({ status: "failed", questions: undefined });
  });

  it("marks a denied approval", () => {
    const result = apply([
      { type: "tool_started", callId: "c1", name: "Write", title: "Write a.ts" },
      { type: "approval_requested", approvalId: "a1", callId: "c1", note: "Write" },
      { type: "approval_resolved", approvalId: "a1", callId: "c1", approved: false },
    ]);
    expect(result.parts[0]).toMatchObject({ status: "denied" });
  });

  it("shows a message added to the turn where the agent read it", () => {
    const result = apply([
      { type: "text_delta", delta: "Working." },
      { type: "steered", id: "q1", text: "Use pnpm." },
      { type: "text_delta", delta: "Switching to pnpm." },
    ]);
    expect(result.parts).toEqual([
      { type: "text", text: "Working." },
      { type: "steer", id: "q1", text: "Use pnpm." },
      { type: "text", text: "Switching to pnpm." },
    ]);
  });

  it("closes unfinished tools when the run stops", () => {
    const result = apply([
      { type: "tool_started", callId: "c1", name: "Bash", title: "sleep" },
      { type: "run_finished", status: "cancelled" },
    ]);
    expect(result.status).toBe("cancelled");
    expect(result.parts[0]).toMatchObject({ status: "failed" });
  });

  it("keeps earlier usage fields when a later event omits them", () => {
    const result = apply([
      { type: "usage", inputTokens: 10, outputTokens: 5 },
      { type: "usage", costUsd: 0.01 },
    ]);
    expect(result.usage).toEqual({ inputTokens: 10, outputTokens: 5, costUsd: 0.01 });
  });

  it("shows a compaction where it began and fills it in as it ends", () => {
    const result = apply([
      { type: "text_delta", delta: "Before." },
      { type: "compaction", id: "c1", status: "running", tokensBefore: 180_000 },
      { type: "compaction", id: "c1", status: "done", tokensAfter: 12_000, summary: "Summary." },
      { type: "text_delta", delta: "After." },
    ]);
    expect(result.parts).toEqual([
      { type: "text", text: "Before." },
      {
        type: "compaction",
        id: "c1",
        status: "done",
        tokensBefore: 180_000,
        tokensAfter: 12_000,
        summary: "Summary.",
        note: undefined,
      },
      { type: "text", text: "After." },
    ]);
  });

  it("leaves a compaction unfinished when the run stops during it", () => {
    const result = apply([
      { type: "compaction", id: "c1", status: "running" },
      { type: "run_finished", status: "cancelled" },
    ]);
    expect(result.parts[0]).toMatchObject({ type: "compaction", status: "failed" });
  });

  it("follows the context size as the turn goes on", () => {
    const result = apply([
      { type: "usage", contextTokens: 1_000, contextWindow: 200_000 },
      { type: "usage", inputTokens: 10, contextTokens: 1_500 },
    ]);
    expect(result.usage).toMatchObject({ contextTokens: 1_500, contextWindow: 200_000 });
  });
});

describe("deriveThreadTitle", () => {
  it("uses the first non-empty line", () => {
    expect(deriveThreadTitle("\n  Fix the login bug  \nmore")).toBe("Fix the login bug");
  });

  it("shortens long prompts", () => {
    expect(deriveThreadTitle("x".repeat(100))).toHaveLength(58);
  });

  it("falls back for empty prompts", () => {
    expect(deriveThreadTitle("   ")).toBe("New thread");
  });
});
