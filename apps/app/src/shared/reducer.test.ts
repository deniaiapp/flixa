import { describe, expect, it } from "vitest";
import { applyRunEvent, deriveThreadTitle, replySummary } from "./reducer";
import { toolAwaitsUser, type AssistantMessage, type RunEvent, type ToolPart } from "./types";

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

describe("a sub-agent's conversation", () => {
  const task: RunEvent = {
    type: "tool_started",
    callId: "task",
    name: "Task",
    title: "Task look",
    input: "Look around.",
  };

  it("goes into the call that started it, and the reply's own text stays apart", () => {
    const result = apply([
      { type: "text_delta", delta: "I will ask." },
      task,
      { type: "reasoning_delta", delta: "Hm", parentCallId: "task" },
      { type: "text_delta", delta: "Read", parentCallId: "task" },
      { type: "text_delta", delta: "ing.", parentCallId: "task" },
      { type: "tool_started", callId: "c1", name: "Bash", title: "Bash: ls", parentCallId: "task" },
      { type: "tool_output", callId: "c1", output: "a" },
      { type: "text_delta", delta: " Meanwhile." },
      { type: "tool_finished", callId: "c1", status: "done", output: "a\nb" },
      { type: "tool_finished", callId: "task", status: "done", output: "Report." },
    ]);
    expect(result.parts).toMatchObject([
      { type: "text", text: "I will ask." },
      {
        type: "tool",
        callId: "task",
        status: "done",
        input: "Look around.",
        output: "Report.",
        transcript: [
          { type: "reasoning", text: "Hm" },
          { type: "text", text: "Reading." },
          { type: "tool", callId: "c1", status: "done", output: "a\nb" },
        ],
      },
      { type: "text", text: " Meanwhile." },
    ]);
  });

  it("asks for an approval inside it, and moves a call that was shown too early", () => {
    const result = apply([
      task,
      // Asked about before the sub-agent's message said whose call it is.
      { type: "tool_started", callId: "c1", name: "Bash", title: "Bash: rm x" },
      { type: "approval_requested", approvalId: "a1", callId: "c1", note: "Run it?" },
      {
        type: "tool_started",
        callId: "c1",
        name: "Bash",
        title: "Bash: rm x",
        input: "rm x",
        parentCallId: "task",
      },
    ]);
    expect(result.parts).toHaveLength(1);
    const call = result.parts[0] as ToolPart;
    expect(call.transcript).toMatchObject([
      { callId: "c1", status: "pending_approval", approvalId: "a1", input: "rm x" },
    ]);
    expect(toolAwaitsUser(call)).toBe(true);

    const stopped = applyRunEvent(result, { type: "run_finished", status: "cancelled" });
    expect(stopped.parts).toMatchObject([
      { callId: "task", status: "failed", transcript: [{ callId: "c1", status: "failed" }] },
    ]);
    expect(toolAwaitsUser(stopped.parts[0] as ToolPart)).toBe(false);
  });

  it("leaves out what a sub-agent of another reply says and does", () => {
    const result = apply([
      { type: "text_delta", delta: "Hi", parentCallId: "gone" },
      { type: "tool_started", callId: "c1", name: "Read", title: "Read a", parentCallId: "gone" },
      { type: "tool_finished", callId: "c1", status: "done", output: "x" },
    ]);
    expect(result.parts).toEqual([]);
  });
});

describe("replySummary", () => {
  it("is the reply's last text, without its Markdown, on one line", () => {
    const result = apply([
      { type: "text_delta", delta: "I will look." },
      { type: "tool_started", callId: "c1", name: "Bash", title: "ls" },
      { type: "tool_finished", callId: "c1", status: "done", output: "" },
      {
        type: "text_delta",
        delta:
          "## Done\n\n**Fixed** the `login` bug in [auth.ts](src/auth.ts).\n\n```ts\nconst a = 1;\n```\n\n- Tests pass",
      },
    ]);
    expect(replySummary(result)).toBe("Done Fixed the login bug in auth.ts. Tests pass");
  });

  it("is shortened, and empty for a reply that ended without text", () => {
    expect(replySummary(apply([{ type: "text_delta", delta: "x".repeat(300) }]))).toHaveLength(200);
    expect(
      replySummary(apply([{ type: "tool_started", callId: "c1", name: "Bash", title: "ls" }])),
    ).toBe("");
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
