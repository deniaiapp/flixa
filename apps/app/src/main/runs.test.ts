import { describe, expect, it } from "vitest";
import type { Project, Thread, ThreadEvent } from "../shared/types";
import type { ProviderRegistry } from "./providers/registry";
import type { Provider, RunContext, RunOutcome } from "./providers/types";
import { RunManager, type RunNotice } from "./runs";
import type { Store, StoredThread } from "./store";

const project: Project = { id: "p", name: "p", path: "/p", createdAt: 0 };

function setup(snapshot?: () => Promise<string | null>) {
  const thread: Thread = {
    id: "t",
    projectId: "p",
    title: "New thread",
    provider: "flixa",
    providerLabel: "Deni AI Flixa",
    model: "m",
    approval: "safe",
    createdAt: 0,
    updatedAt: 0,
    messages: [],
  };
  const stored: StoredThread = { thread, state: {} };
  const store = {
    getThread: async () => stored,
    listProjects: async () => [project],
    saveThread: async () => undefined,
  } as unknown as Store;

  /** Each run waits here until the test finishes it. */
  const pending: Array<{
    context: RunContext;
    finish: (outcome: RunOutcome) => void;
    fail: (error: Error) => void;
  }> = [];
  const provider = {
    run: (context: RunContext) =>
      new Promise<RunOutcome>((finish, fail) => pending.push({ context, finish, fail })),
  } as unknown as Provider;
  const providers = { get: async () => provider } as unknown as ProviderRegistry;

  const events: ThreadEvent[] = [];
  const notices: RunNotice[] = [];
  const runs = new RunManager(
    store,
    providers,
    (event) => events.push(event),
    () => undefined,
    (notice) => notices.push(notice),
    snapshot,
  );
  const prompts = () =>
    thread.messages.flatMap((message) => (message.role === "user" ? [message.text] : []));
  return { runs, pending, events, notices, prompts, thread, stored };
}

/** Let the run's promise chain and the queued start settle. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("RunManager queue", () => {
  it("queues a message sent during a run and sends it when the run completes", async () => {
    const { runs, pending, notices, prompts } = setup();
    await runs.submit("t", "first");
    await runs.submit("t", "second");
    expect(runs.queued("t").map((message) => message.text)).toEqual(["second"]);
    expect(prompts()).toEqual(["first"]);

    pending[0]!.finish({ state: {}, status: "completed" });
    await settle();
    expect(runs.queued("t")).toEqual([]);
    expect(prompts()).toEqual(["first", "second"]);
    // No notice between queued runs; one when the last run ends.
    expect(notices).toEqual([]);

    pending[1]!.finish({ state: {}, status: "completed" });
    await settle();
    expect(notices).toEqual([
      { kind: "finished", threadId: "t", title: "first", status: "completed" },
    ]);
  });

  it("keeps the queue when the run fails, and sends a message on request", async () => {
    const { runs, pending, notices, prompts } = setup();
    await runs.submit("t", "first");
    await runs.submit("t", "second");
    await runs.submit("t", "third");

    pending[0]!.fail(new Error("boom"));
    await settle();
    expect(runs.isRunning("t")).toBe(false);
    expect(runs.queued("t").map((message) => message.text)).toEqual(["second", "third"]);
    expect(notices.map((notice) => notice.kind === "finished" && notice.status)).toEqual([
      "failed",
    ]);

    await runs.sendQueued("t", runs.queued("t")[1]!.id);
    expect(prompts()).toEqual(["first", "third"]);
    expect(runs.queued("t").map((message) => message.text)).toEqual(["second"]);
  });

  it("reports queue changes and removals to the renderer", async () => {
    const { runs, events } = setup();
    await runs.submit("t", "first");
    await runs.submit("t", "second");
    const queuedId = runs.queued("t")[0]!.id;
    runs.removeQueued("t", queuedId);
    const changes = events.flatMap(({ event }) =>
      event.type === "queue_changed" ? [event.queued.length] : [],
    );
    expect(changes).toEqual([1, 0]);
  });

  it("does not send the queue after the user stops the run", async () => {
    const { runs, pending, notices } = setup();
    await runs.submit("t", "first");
    await runs.submit("t", "second");
    runs.stop("t");
    pending[0]!.fail(new Error("aborted"));
    await settle();
    expect(runs.isRunning("t")).toBe(false);
    expect(runs.queued("t")).toHaveLength(1);
    expect(notices).toEqual([]);
  });
});

describe("RunManager checkpoints", () => {
  it("records a snapshot of the project before and after the turn", async () => {
    const ids = ["a".repeat(40), "b".repeat(40)];
    const { runs, pending, thread } = setup(async () => ids.shift() ?? null);
    await runs.submit("t", "first");
    pending[0]!.finish({ state: {}, status: "completed" });
    await settle();
    const reply = thread.messages.at(-1);
    expect(reply?.role === "assistant" && reply.checkpoint).toEqual({
      before: "a".repeat(40),
      after: "b".repeat(40),
      stateMark: 0,
    });
    expect(reply?.role === "assistant" && reply.status).toBe("completed");
  });

  it("records nothing when the project is not a repository", async () => {
    const { runs, pending, thread } = setup();
    await runs.submit("t", "first");
    pending[0]!.finish({ state: {}, status: "completed" });
    await settle();
    const reply = thread.messages.at(-1);
    expect(reply?.role === "assistant" && reply.checkpoint).toEqual({
      before: undefined,
      after: undefined,
      stateMark: 0,
    });
  });
});

describe("RunManager carry-over", () => {
  it("sends the kept conversation ahead of the next message once, then clears it", async () => {
    const { runs, pending, stored, prompts } = setup();
    stored.state = { carryOver: "EARLIER" };
    await runs.submit("t", "next");
    expect(pending[0]!.context.prompt).toBe("EARLIER\nnext");
    // The transcript shows only what the user typed.
    expect(prompts()).toEqual(["next"]);
    pending[0]!.finish({ state: { ...pending[0]!.context.state }, status: "completed" });
    await settle();
    expect(stored.state.carryOver).toBeUndefined();

    await runs.submit("t", "again");
    expect(pending[1]!.context.prompt).toBe("again");
  });

  it("keeps it for a retry when the run fails", async () => {
    const { runs, pending, stored } = setup();
    stored.state = { carryOver: "EARLIER" };
    await runs.submit("t", "next");
    pending[0]!.fail(new Error("boom"));
    await settle();
    expect(stored.state.carryOver).toBe("EARLIER");
  });
});
