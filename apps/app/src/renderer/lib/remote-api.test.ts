import { describe, expect, it } from "vitest";
import { noticeOf } from "./remote-api";

describe("noticeOf", () => {
  it("is worth a notification when a run needs the user or ends by itself", () => {
    expect(
      noticeOf({ type: "approval_requested", approvalId: "a", callId: "c", note: "Run npm test" }),
    ).toBe("Needs approval: Run npm test");
    expect(
      noticeOf({
        type: "questions_asked",
        questionsId: "q",
        callId: "c",
        questions: [{ question: "Which one?", header: "Pick", options: [], multiSelect: false }],
      }),
    ).toBe("Which one?");
    expect(noticeOf({ type: "run_finished", status: "completed" })).toBe("The run finished.");
    expect(noticeOf({ type: "run_finished", status: "completed", summary: "Fixed it." })).toBe(
      "Fixed it.",
    );
    expect(noticeOf({ type: "run_finished", status: "failed", error: "x" })).toBe(
      "The run failed.",
    );
  });

  it("is not for a run the user stopped, or for what streams by", () => {
    expect(noticeOf({ type: "run_finished", status: "cancelled" })).toBeNull();
    expect(noticeOf({ type: "text_delta", delta: "Hi" })).toBeNull();
    expect(noticeOf({ type: "title_changed", title: "New" })).toBeNull();
  });
});
