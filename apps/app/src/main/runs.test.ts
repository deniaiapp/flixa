import { describe, expect, it } from "vitest";
import type { Project, Thread, ThreadEvent } from "../shared/types";
import type { ProviderRegistry } from "./providers/registry";
import type { Provider, RunContext, RunOutcome, SteerMessage } from "./providers/types";
import type { Attachments } from "./attachments";
import { RunManager, type RunNotice } from "./runs";
import type { Store, StoredThread } from "./store";

const project: Project = { id: "p", name: "p", path: "/p", createdAt: 0 };

function setup(
  snapshot?: () => Promise<string | null>,
  generateTitle?: Provider["generateTitle"],
  attachments?: Attachments,
) {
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
    getProject: async () => project,
    saveThread: async () => undefined,
  } as unknown as Store;

  /** Each run waits here until the test finishes it. */
  const pending: Array<{
    context: RunContext;
    finish: (outcome: RunOutcome) => void;
    fail: (error: Error) => void;
  }> = [];
  /** Messages handed to the turn in progress. */
  const steers: SteerMessage[] = [];
  const provider = {
    label: "Test agent",
    run: (context: RunContext) =>
      new Promise<RunOutcome>((finish, fail) => pending.push({ context, finish, fail })),
    steer: async (_threadId: string, message: SteerMessage) => void steers.push(message),
    generateTitle,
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
    attachments,
    async () => true,
  );
  const prompts = () =>
    thread.messages.flatMap((message) => (message.role === "user" ? [message.text] : []));
  return { runs, pending, events, notices, prompts, thread, stored, steers, provider };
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

    // The notice says what the reply ended with.
    pending[1]!.context.emit({ type: "text_delta", delta: "**Both** are done." });
    pending[1]!.finish({ state: {}, status: "completed" });
    await settle();
    expect(notices).toEqual([
      {
        kind: "finished",
        threadId: "t",
        title: "first",
        status: "completed",
        summary: "Both are done.",
      },
    ]);
  });

  it("sends everything queued during a run together, as one message", async () => {
    const { runs, pending, prompts, thread } = setup();
    await runs.submit("t", "first");
    await runs.submit("t", "second");
    await runs.submit("t", "third");

    pending[0]!.finish({ state: {}, status: "completed" });
    await settle();
    expect(runs.queued("t")).toEqual([]);
    expect(prompts()).toEqual(["first", "second\n\nthird"]);
    expect(pending).toHaveLength(2);
    expect(pending[1]!.context.prompt).toBe("second\n\nthird");
    expect(thread.messages.filter((message) => message.role === "user")).toHaveLength(2);
  });

  it("keeps a queued message for the next turn when its images no longer fit", async () => {
    // Images that need no files: nothing is read from disk.
    const attachments = {
      refs: () => ({ add: () => undefined }),
      load: async () => [],
    } as unknown as Attachments;
    const { runs, pending, prompts } = setup(undefined, undefined, attachments);
    const images = (count: number, name: string) =>
      Array.from({ length: count }, (_, index) => ({
        id: `${name}${index}`,
        name: `${name}${index}.png`,
        mediaType: "image/png",
        size: 1,
      }));
    await runs.submit("t", "first");
    await runs.submit("t", "second", images(5, "a"));
    await runs.submit("t", "third", images(5, "b"));

    pending[0]!.finish({ state: {}, status: "completed" });
    await settle();
    expect(prompts()).toEqual(["first", "second"]);
    expect(runs.queued("t").map((message) => message.text)).toEqual(["third"]);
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

describe("RunManager steer", () => {
  it("hands a queued message to the turn in progress and shows it once the agent has it", async () => {
    const { runs, pending, events, prompts, thread, steers } = setup();
    await runs.submit("t", "first");
    await runs.submit("t", "second");
    const queuedId = runs.queued("t")[0]!.id;

    await runs.sendQueued("t", queuedId);
    expect(steers).toEqual([{ id: queuedId, text: "second", images: [] }]);
    // Still in the queue, and it cannot be taken back.
    expect(runs.queued("t")).toMatchObject([{ id: queuedId, steering: true }]);
    runs.removeQueued("t", queuedId);
    expect(runs.queued("t")).toHaveLength(1);

    pending[0]!.context.steered(queuedId);
    expect(runs.queued("t")).toEqual([]);
    expect(events.map(({ event }) => event).filter((event) => event.type === "steered")).toEqual([
      { type: "steered", id: queuedId, text: "second" },
    ]);
    const reply = thread.messages.at(-1);
    expect(reply?.role === "assistant" && reply.parts).toEqual([
      { type: "steer", id: queuedId, text: "second" },
    ]);

    pending[0]!.finish({ state: {}, status: "completed" });
    await settle();
    // It was part of the first turn; no turn of its own follows.
    expect(prompts()).toEqual(["first"]);
    expect(pending).toHaveLength(1);
  });

  it("sends a message the agent did not take as the next turn", async () => {
    const { runs, pending, prompts } = setup();
    await runs.submit("t", "first");
    await runs.submit("t", "second");
    await runs.sendQueued("t", runs.queued("t")[0]!.id);

    pending[0]!.finish({ state: {}, status: "completed" });
    await settle();
    expect(prompts()).toEqual(["first", "second"]);
    expect(runs.queued("t")).toEqual([]);
  });

  it("keeps the message queued when the provider cannot steer", async () => {
    const { runs, provider } = setup();
    delete (provider as { steer?: unknown }).steer;
    await runs.submit("t", "first");
    await runs.submit("t", "second");
    await expect(runs.sendQueued("t", runs.queued("t")[0]!.id)).rejects.toThrow(
      "Test agent takes a new message only between turns.",
    );
    expect(runs.queued("t")).toMatchObject([{ text: "second" }]);
    expect(runs.queued("t")[0]!.steering).toBeUndefined();
  });
});

describe("RunManager background tasks", () => {
  it("keeps what a provider reports and tells the renderer", () => {
    const { runs, events } = setup();
    const task = { id: "bg_1", kind: "shell" as const, title: "pnpm dev", startedAt: 1 };
    runs.setBackgroundTasks("t", [task]);
    expect(runs.backgroundTasks("t")).toEqual([task]);
    runs.setBackgroundTasks("t", []);
    // Nothing to report twice.
    runs.setBackgroundTasks("t", []);
    expect(events.map(({ event }) => event)).toEqual([
      { type: "background_tasks_changed", tasks: [task] },
      { type: "background_tasks_changed", tasks: [] },
    ]);
  });

  it("shows a turn the agent began itself as a run without a user message", async () => {
    const { runs, pending, events, notices, thread } = setup();
    await runs.submit("t", "first");
    pending[0]!.finish({ state: {}, status: "completed" });
    await settle();

    runs.wake("t");
    // A second report of the same turn changes nothing.
    runs.wake("t");
    await settle();
    expect(pending).toHaveLength(2);
    expect(pending[1]!.context.wake).toBe(true);
    expect(pending[1]!.context.prompt).toBe("");
    expect(thread.messages.map((message) => message.role)).toEqual([
      "user",
      "assistant",
      "assistant",
    ]);
    const started = events.flatMap(({ event }) => (event.type === "run_started" ? [event] : []));
    expect(started[1]!.userMessage).toBeUndefined();

    pending[1]!.finish({ state: {}, status: "completed" });
    await settle();
    expect(notices.map((notice) => notice.kind)).toEqual(["finished", "finished"]);
  });

  it("leaves a running thread alone when its agent reports a turn", async () => {
    const { runs, pending } = setup();
    await runs.submit("t", "first");
    runs.wake("t");
    await settle();
    expect(pending).toHaveLength(1);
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

describe("RunManager titles", () => {
  const titles = (events: ThreadEvent[]) =>
    events.flatMap(({ event }) => (event.type === "title_changed" ? [event.title] : []));

  it("names a new thread with the provider's title", async () => {
    const asked: string[] = [];
    const { runs, events, thread } = setup(undefined, async ({ prompt }) => {
      asked.push(prompt);
      return "Fix the login redirect";
    });
    await runs.start("t", "the login page sends me back to /login, why?");
    await settle();
    expect(asked).toEqual(["the login page sends me back to /login, why?"]);
    expect(thread.title).toBe("Fix the login redirect");
    expect(titles(events)).toEqual(["Fix the login redirect"]);
  });

  it("keeps a title the user typed while the title was written", async () => {
    let answer: (title: string) => void = () => undefined;
    const { runs, events, thread } = setup(
      undefined,
      () => new Promise<string>((resolve) => (answer = resolve)),
    );
    await runs.start("t", "hello");
    thread.title = "Mine";
    answer("Generated");
    await settle();
    expect(thread.title).toBe("Mine");
    expect(titles(events)).toEqual([]);
  });

  it("keeps the title from the message when the provider fails or has none", async () => {
    const failing = setup(undefined, async () => {
      throw new Error("offline");
    });
    await failing.runs.start("t", "hello there");
    await settle();
    expect(failing.thread.title).toBe("hello there");

    const none = setup();
    await none.runs.start("t", "hello there");
    await settle();
    expect(none.thread.title).toBe("hello there");
  });

  it("takes a title the agent gives its session, until the user types one", async () => {
    const { runs, pending, events, thread } = setup();
    await runs.start("t", "hello");
    pending[0]?.context.suggestTitle('"Greeting"');
    await settle();
    expect(thread.title).toBe("Greeting");
    pending[0]?.context.suggestTitle("Greeting and setup");
    await settle();
    expect(thread.title).toBe("Greeting and setup");
    thread.title = "Mine";
    pending[0]?.context.suggestTitle("Something else");
    await settle();
    expect(thread.title).toBe("Mine");
    expect(titles(events)).toEqual(["Greeting", "Greeting and setup"]);
  });

  it("gives the provider the thread's model", async () => {
    let model = "";
    const { runs } = setup(undefined, async (request) => {
      model = request.model;
      return null;
    });
    await runs.start("t", "hello");
    await settle();
    expect(model).toBe("m");
  });

  it("asks once, for the first message only", async () => {
    let count = 0;
    const { runs, pending } = setup(undefined, async () => {
      count += 1;
      return "Title";
    });
    await runs.start("t", "first");
    pending[0]?.finish({ state: {}, status: "completed" });
    await settle();
    await runs.start("t", "second");
    await settle();
    expect(count).toBe(1);
  });
});

describe("RunManager approvals", () => {
  const approvalIds = (events: ThreadEvent[]) =>
    events.flatMap(({ event }) => (event.type === "approval_requested" ? [event] : []));

  it("asks once for what the user allowed for the rest of the thread", async () => {
    const { runs, pending, events } = setup();
    await runs.submit("t", "first");
    const context = pending[0]!.context;
    context.emit({ type: "tool_started", callId: "c1", name: "Bash", title: "$ pnpm test" });

    const first = context.requestApproval("c1", "Run the tests", "shell:pnpm test");
    const asked = approvalIds(events);
    expect(asked).toHaveLength(1);
    expect(asked[0]!.canRemember).toBe(true);
    runs.respondApproval(asked[0]!.approvalId, true, true);
    expect(await first).toBe(true);

    // The same command runs without a question; another command still asks.
    expect(await context.requestApproval("c2", "Run the tests", "shell:pnpm test")).toBe(true);
    expect(approvalIds(events)).toHaveLength(1);
    const other = context.requestApproval("c3", "Remove files", "shell:rm -rf dist");
    expect(approvalIds(events)).toHaveLength(2);
    runs.respondApproval(approvalIds(events)[1]!.approvalId, false, true);
    expect(await other).toBe(false);
    // A denial is never remembered.
    void context.requestApproval("c4", "Remove files", "shell:rm -rf dist");
    expect(approvalIds(events)).toHaveLength(3);
  });

  it("answers the calls of the same kind that were waiting, and forgets on request", async () => {
    const { runs, pending, events } = setup();
    await runs.submit("t", "first");
    const context = pending[0]!.context;
    const one = context.requestApproval("c1", "Edit a.ts", "tool:Edit");
    const two = context.requestApproval("c2", "Edit b.ts", "tool:Edit");
    runs.respondApproval(approvalIds(events)[0]!.approvalId, true, true);
    expect(await Promise.all([one, two])).toEqual([true, true]);

    runs.forgetApprovals("t");
    void context.requestApproval("c3", "Edit c.ts", "tool:Edit");
    expect(approvalIds(events)).toHaveLength(3);
  });

  it("offers no remembering for a call without a key, and remembers nothing for one", async () => {
    const { runs, pending, events } = setup();
    await runs.submit("t", "first");
    const context = pending[0]!.context;
    const first = context.requestApproval("c1", "Something");
    expect(approvalIds(events)[0]!.canRemember).toBeUndefined();
    runs.respondApproval(approvalIds(events)[0]!.approvalId, true, true);
    expect(await first).toBe(true);
    void context.requestApproval("c2", "Something");
    expect(approvalIds(events)).toHaveLength(2);
  });
});
