import { describe, expect, it } from "vitest";
import type { AssistantPart } from "../../shared/types";
import { runActivity } from "./run-status";

const tool = (patch: Partial<Extract<AssistantPart, { type: "tool" }>>): AssistantPart => ({
  type: "tool",
  callId: "c1",
  name: "Bash",
  title: "Bash: npm test",
  status: "running",
  ...patch,
});

describe("runActivity", () => {
  const of = (...parts: AssistantPart[]) => runActivity({ parts });

  it("is working before anything has come", () => {
    expect(of()).toBe("Working…");
  });

  it("follows the last thing in the reply", () => {
    expect(of({ type: "text", text: "Let me look." }, { type: "reasoning", text: "Hm" })).toBe(
      "Thinking…",
    );
    expect(of({ type: "reasoning", text: "Hm" }, { type: "text", text: "Here" })).toBe("Writing…");
    expect(of(tool({}))).toBe("Running Bash…");
    expect(of(tool({ writing: true }))).toBe("Working…");
    expect(of(tool({ status: "pending_approval" }))).toBe("Waiting for your approval…");
    // A finished call: the model is deciding what comes next.
    expect(of(tool({ status: "done" }))).toBe("Working…");
    expect(of({ type: "compaction", id: "compaction-1", status: "running" })).toBe(
      "Compacting the conversation…",
    );
    expect(of({ type: "steer", id: "s1", text: "Also the tests" })).toBe("Working…");
  });
});
