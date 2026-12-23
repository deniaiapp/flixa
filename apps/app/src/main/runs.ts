import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyRunEvent, deriveThreadTitle, replySummary } from "../shared/reducer";
import { Attachments, MAX_IMAGES_PER_MESSAGE, type ImageRefs } from "./attachments";
import type {
  AssistantMessage,
  BackgroundTask,
  ImageAttachment,
  Project,
  QueuedMessage,
  RunEvent,
  RunStatus,
  ThreadEvent,
  UserMessage,
  ToolQuestion,
} from "../shared/types";
import type { ProviderRegistry } from "./providers/registry";
import { errorMessage, type Provider, type RunContext } from "./providers/types";
import { cleanTitle, TITLE_TIMEOUT_MS } from "./titles";
import type { Store, StoredThread } from "./store";
import { tm } from "./messages";
import { projectForRun } from "./worktrees";

const SAVE_INTERVAL_MS = 750;

interface ActiveRun {
  controller: AbortController;
  stored: StoredThread;
  provider: Provider;
  imageRefs: ImageRefs;
  saveTimer: ReturnType<typeof setTimeout> | null;
}

interface PendingApproval {
  threadId: string;
  callId: string;
  /** What "always allow" would remember; null when the call cannot be remembered. */
  key: string | null;
  resolve: (approved: boolean) => void;
}

interface PendingQuestions {
  threadId: string;
  resolve: (answers: string[][] | null) => void;
}

/** Something the user may want to hear about while the window is in the background. */
export type RunNotice =
  | {
      kind: "finished";
      threadId: string;
      title: string;
      status: Exclude<RunStatus, "running">;
      /** What the reply of a completed run ended with (`replySummary`), when it has text. */
      summary?: string;
    }
  | { kind: "approval"; threadId: string; title: string; note: string };

/** Starts, streams, stops, and saves agent runs; one run per thread at a time. */
export class RunManager {
  private readonly runs = new Map<string, ActiveRun>();
  private readonly approvals = new Map<string, PendingApproval>();
  /**
   * Thread id -> the kinds of tool call (`approvalKey`) the user allowed for the rest of
   * the thread. In memory only: a start of the app asks again.
   */
  private readonly allowed = new Map<string, Set<string>>();
  private readonly questions = new Map<string, PendingQuestions>();
  /** Follow-ups sent while a thread was running. In memory only. */
  private readonly queues = new Map<string, QueuedMessage[]>();
  /** Threads whose run is being set up; they count as running. */
  private readonly starting = new Set<string>();
  /** What each thread's agent has running in the background, as its provider reported it. */
  private readonly tasks = new Map<string, BackgroundTask[]>();
  /**
   * Thread id -> the title this app gave the thread. Only a thread that still has it gets
   * a new one, so a title the user typed stays. In memory only.
   */
  private readonly autoTitles = new Map<string, string>();

  constructor(
    private readonly store: Store,
    private readonly providers: ProviderRegistry,
    private readonly send: (event: ThreadEvent) => void,
    private readonly threadsChanged: () => void,
    private readonly notify: (notice: RunNotice) => void = () => undefined,
    /** Snapshot of a project folder as a git tree id; null when it is not a repository. */
    private readonly snapshot: (projectPath: string) => Promise<string | null> = async () => null,
    /** Where message images are saved. The default has none (tests). */
    private readonly attachments: Attachments = new Attachments(
      join(tmpdir(), "flixa-app-no-attachments"),
    ),
    /** Whether new threads get a title from the provider's light model (a setting). */
    private readonly generateTitles: () => Promise<boolean> = async () => false,
  ) {}

  queued(threadId: string): QueuedMessage[] {
    return this.queues.get(threadId) ?? [];
  }

  /** Start a run, or queue the message behind the one in progress. */
  async submit(threadId: string, text: string, images: ImageAttachment[] = []): Promise<void> {
    if (!this.isRunning(threadId)) {
      await this.start(threadId, text, images);
      return;
    }
    const prompt = text.trim();
    if (!prompt && images.length === 0) {
      throw new Error("The message is empty.");
    }
    this.setQueue(threadId, [
      ...this.queued(threadId),
      {
        id: randomUUID(),
        text: prompt,
        createdAt: Date.now(),
        ...(images.length > 0 ? { images } : {}),
      },
    ]);
  }

  /** Take a message out of the queue. One already handed to the agent stays. */
  removeQueued(threadId: string, messageId: string): void {
    this.setQueue(
      threadId,
      this.queued(threadId).filter((message) => message.id !== messageId || message.steering),
    );
  }

  private dropQueued(threadId: string, messageId: string): void {
    this.setQueue(
      threadId,
      this.queued(threadId).filter((message) => message.id !== messageId),
    );
  }

  /**
   * Send one queued message now, by the user's choice; the rest stay queued behind it. An idle thread starts a
   * run with it. A running one gets it added to the turn in progress (a steer): it stays
   * in the queue, marked, until the agent takes it.
   */
  async sendQueued(threadId: string, messageId: string): Promise<void> {
    const run = this.runs.get(threadId);
    if (run) {
      await this.steer(threadId, run, messageId);
      return;
    }
    if (this.starting.has(threadId)) {
      throw new Error("This thread is already running.");
    }
    const message = this.queued(threadId).find((candidate) => candidate.id === messageId);
    if (!message) {
      return;
    }
    await this.start(threadId, message.text, message.images ?? []);
    this.dropQueued(threadId, messageId);
  }

  /**
   * Send the queued messages together, as one message: what the user added while the agent
   * worked is one request to it, not a turn each. Images count toward one message's limit,
   * so a message whose images no longer fit waits with those behind it for the next turn.
   */
  private async sendQueue(threadId: string): Promise<void> {
    const batch: QueuedMessage[] = [];
    let images = 0;
    for (const message of this.queued(threadId)) {
      images += message.images?.length ?? 0;
      if (batch.length > 0 && images > MAX_IMAGES_PER_MESSAGE) {
        break;
      }
      batch.push(message);
    }
    if (batch.length === 0) {
      return;
    }
    await this.start(
      threadId,
      batch
        .map((message) => message.text)
        .filter(Boolean)
        .join("\n\n"),
      batch.flatMap((message) => message.images ?? []),
    );
    const sent = new Set(batch.map((message) => message.id));
    this.setQueue(
      threadId,
      this.queued(threadId).filter((message) => !sent.has(message.id)),
    );
  }

  private async steer(threadId: string, run: ActiveRun, messageId: string): Promise<void> {
    const queuedMessage = () =>
      this.queued(threadId).find((candidate) => candidate.id === messageId);
    const message = queuedMessage();
    if (!message || message.steering) {
      return;
    }
    if (!run.provider.steer) {
      throw new Error(
        `${run.provider.label} takes a new message only between turns. It is sent when this run ends.`,
      );
    }
    this.markSteering(threadId, messageId, true);
    try {
      const images = await this.attachments.load(threadId, message.images ?? []);
      // The run may have ended meanwhile, and the queue sent the message as the next turn.
      if (this.runs.get(threadId) !== run || !queuedMessage()?.steering) {
        return;
      }
      run.imageRefs.add(images);
      await run.provider.steer(threadId, { id: messageId, text: message.text, images });
    } catch (error) {
      this.markSteering(threadId, messageId, false);
      throw error;
    }
  }

  /** Mark one queued message, or with null all of them, as handed to the agent or not. */
  private markSteering(threadId: string, messageId: string | null, steering: boolean): void {
    const queued = this.queued(threadId);
    const changes = (message: QueuedMessage) =>
      (messageId === null || message.id === messageId) && Boolean(message.steering) !== steering;
    if (!queued.some(changes)) {
      return;
    }
    this.setQueue(
      threadId,
      queued.map((message) => {
        if (!changes(message)) {
          return message;
        }
        const { steering: _steering, ...rest } = message;
        return steering ? { ...rest, steering: true } : rest;
      }),
    );
  }

  clearQueue(threadId: string): void {
    if (this.queues.has(threadId)) {
      this.setQueue(threadId, []);
    }
  }

  private setQueue(threadId: string, queued: QueuedMessage[]): void {
    if (queued.length === 0) {
      this.queues.delete(threadId);
    } else {
      this.queues.set(threadId, queued);
    }
    this.send({ threadId, event: { type: "queue_changed", queued } });
  }

  runningThreadIds(): ReadonlySet<string> {
    return new Set(this.runs.keys());
  }

  /** Threads whose agent is at work: a run, or background tasks after one. */
  busyThreadIds(): ReadonlySet<string> {
    const withTasks = [...this.tasks].filter(([, tasks]) => tasks.length > 0).map(([id]) => id);
    return new Set([...this.runs.keys(), ...this.starting, ...withTasks]);
  }

  isRunning(threadId: string): boolean {
    return this.runs.has(threadId) || this.starting.has(threadId);
  }

  backgroundTasks(threadId: string): BackgroundTask[] {
    return this.tasks.get(threadId) ?? [];
  }

  /** A provider's report of what a thread's agent has running in the background. */
  setBackgroundTasks(threadId: string, tasks: BackgroundTask[]): void {
    if (tasks.length === 0 && !this.tasks.has(threadId)) {
      return;
    }
    if (tasks.length === 0) {
      this.tasks.delete(threadId);
    } else {
      this.tasks.set(threadId, tasks);
    }
    this.send({ threadId, event: { type: "background_tasks_changed", tasks } });
  }

  async stopBackgroundTask(threadId: string, taskId: string): Promise<void> {
    const stored = await this.store.getThread(threadId);
    if (!stored || !this.backgroundTasks(threadId).some((task) => task.id === taskId)) {
      return;
    }
    const provider = await this.providers.get(stored.thread.provider);
    await provider.stopBackgroundTask?.(threadId, taskId);
  }

  async start(threadId: string, text: string, images: ImageAttachment[] = []): Promise<void> {
    const prompt = text.trim();
    if (!prompt && images.length === 0) {
      throw new Error("The message is empty.");
    }
    await this.begin(threadId, { prompt, images });
  }

  /**
   * The agent of an idle thread began a turn itself (a background task of its ended): show
   * it as a run without a user message. A running thread already shows what the agent does.
   */
  wake(threadId: string): void {
    if (!this.isRunning(threadId)) {
      void this.begin(threadId, null).catch(() => undefined);
    }
  }

  /** Start a run: with the user's message, or with none when the agent began the turn. */
  private async begin(
    threadId: string,
    input: { prompt: string; images: ImageAttachment[] } | null,
  ): Promise<void> {
    if (this.isRunning(threadId)) {
      throw new Error("This thread is already running.");
    }
    this.starting.add(threadId);
    try {
      await this.launch(threadId, input);
    } finally {
      this.starting.delete(threadId);
    }
  }

  private async launch(
    threadId: string,
    input: { prompt: string; images: ImageAttachment[] } | null,
  ): Promise<void> {
    const prompt = input?.prompt ?? "";
    const images = input?.images ?? [];
    const stored = await this.store.getThread(threadId);
    if (!stored) {
      throw new Error("Thread not found.");
    }
    const saved = await this.store.getProject(stored.thread.projectId);
    if (!saved) {
      throw new Error("The thread's project was removed.");
    }
    // A thread with a worktree of its own works there: the agent, and the snapshots.
    const project = await projectForRun(saved, stored.thread);
    const provider = await this.providers.get(stored.thread.provider);

    const now = Date.now();
    const userMessage: UserMessage | null = input
      ? {
          id: randomUUID(),
          role: "user",
          text: prompt,
          createdAt: now,
          ...(images.length > 0 ? { images } : {}),
        }
      : null;
    const assistant: AssistantMessage = {
      id: randomUUID(),
      role: "assistant",
      provider: stored.thread.provider,
      providerLabel: stored.thread.providerLabel,
      model: stored.thread.model,
      parts: [],
      status: "running",
      createdAt: now,
    };
    const thread = stored.thread;
    const isFirstMessage = thread.messages.length === 0 && userMessage !== null;
    if (isFirstMessage) {
      thread.title = deriveThreadTitle(prompt || tm("image"));
      this.autoTitles.set(threadId, thread.title);
    }
    thread.messages = [...thread.messages, ...(userMessage ? [userMessage] : []), assistant];
    thread.updatedAt = now;

    const imageRefs = this.attachments.refs(threadId);
    const run: ActiveRun = {
      controller: new AbortController(),
      stored,
      provider,
      imageRefs,
      saveTimer: null,
    };
    this.runs.set(threadId, run);
    await this.store.saveThread(stored);
    this.send({
      threadId,
      event: { type: "run_started", ...(userMessage ? { userMessage } : {}), message: assistant },
    });
    this.threadsChanged();
    if (isFirstMessage && prompt) {
      void this.nameThread(stored, provider, prompt, project);
    }

    const emit = (event: RunEvent) => this.apply(threadId, run, assistant.id, event);
    const runImages = await this.attachments.load(threadId, images);
    imageRefs.add(runImages);
    // Where the provider's own conversation list stood, so a rewind can cut back to here.
    emit({
      type: "checkpoint",
      stateMark: (stored.state.flixaItems ?? stored.state.apiMessages ?? []).length,
    });
    // After a rewind, an agent's new session gets the kept conversation ahead of the message.
    const carryOver = input ? stored.state.carryOver : undefined;
    const context: RunContext = {
      thread: { ...thread },
      project,
      ...(input ? {} : { wake: true }),
      prompt: carryOver ? `${carryOver}\n${prompt}` : prompt,
      images: runImages,
      imageRefs,
      state: stored.state,
      signal: run.controller.signal,
      emit,
      suggestTitle: (title) => void this.retitle(stored, cleanTitle(title)),
      requestApproval: (callId, note, key) =>
        this.requestApproval(threadId, run, callId, note, emit, key ?? null),
      askUser: (callId, questions) => this.askUser(threadId, run, callId, questions, emit),
      steered: (id) => {
        const message = this.queued(threadId).find((candidate) => candidate.id === id);
        if (!message) {
          return;
        }
        this.dropQueued(threadId, id);
        emit({
          type: "steered",
          id,
          text: message.text,
          ...(message.images?.length ? { images: message.images } : {}),
        });
      },
    };

    // Snapshots around the turn let the diff panel show what this turn changed.
    const before = await this.snapshot(project.path).catch(() => null);
    if (before) {
      emit({ type: "checkpoint", before });
    }
    const snapshotAfter = async () => {
      const after = before ? await this.snapshot(project.path).catch(() => null) : null;
      if (after) {
        emit({ type: "checkpoint", after });
      }
    };

    let finalStatus: Exclude<RunStatus, "running"> = "failed";
    /** What the reply ended with, for the notification of a completed run. */
    let summary = "";
    void provider
      .run(context)
      .then(
        async (outcome) => {
          stored.state = { ...outcome.state };
          if (input) {
            // The agent has the earlier conversation now.
            delete stored.state.carryOver;
          }
          finalStatus = outcome.status;
          await snapshotAfter();
          const reply = stored.thread.messages.find((message) => message.id === assistant.id);
          summary =
            outcome.status === "completed" && reply?.role === "assistant"
              ? replySummary(reply)
              : "";
          emit({ type: "run_finished", status: outcome.status, ...(summary ? { summary } : {}) });
        },
        async (error: unknown) => {
          finalStatus = run.controller.signal.aborted ? "cancelled" : "failed";
          await snapshotAfter();
          emit(
            run.controller.signal.aborted
              ? { type: "run_finished", status: "cancelled" }
              : { type: "run_finished", status: "failed", error: errorMessage(error) },
          );
        },
      )
      .finally(() => {
        this.rejectApprovals(threadId);
        if (run.saveTimer) {
          clearTimeout(run.saveTimer);
        }
        this.runs.delete(threadId);
        // What the agent did not take in this turn waits like any other queued message.
        this.markSteering(threadId, null, false);
        stored.thread.updatedAt = Date.now();
        void this.store.saveThread(stored).finally(() => this.threadsChanged());
        // A completed run sends the queued follow-ups; after a stopped or failed one they wait.
        if (finalStatus === "completed" && this.queued(threadId).length > 0) {
          void this.sendQueue(threadId).catch(() => undefined);
        } else if (finalStatus !== "cancelled") {
          this.notify({
            kind: "finished",
            threadId,
            title: stored.thread.title,
            status: finalStatus,
            ...(summary ? { summary } : {}),
          });
        }
      });
  }

  /** Ask the provider's light model for a title, beside the first turn. */
  private async nameThread(
    stored: StoredThread,
    provider: Provider,
    prompt: string,
    project: Project,
  ): Promise<void> {
    try {
      if (!provider.generateTitle || !(await this.generateTitles())) {
        return;
      }
      const title = await provider.generateTitle({
        prompt,
        model: stored.thread.model,
        project,
        signal: AbortSignal.timeout(TITLE_TIMEOUT_MS),
      });
      await this.retitle(stored, title);
    } catch {
      // The title from the message stays.
    }
  }

  /**
   * Give the thread a written title in place of the one this app gave it before. Does
   * nothing when the setting is off, or the user renamed, deleted, or emptied the thread.
   */
  private async retitle(stored: StoredThread, title: string | null): Promise<void> {
    const threadId = stored.thread.id;
    try {
      if (!title || title === stored.thread.title || !(await this.generateTitles())) {
        return;
      }
      if (
        this.autoTitles.get(threadId) !== stored.thread.title ||
        stored.thread.messages.length === 0 ||
        (await this.store.getThread(threadId)) !== stored
      ) {
        return;
      }
      stored.thread.title = title;
      this.autoTitles.set(threadId, title);
      await this.store.saveThread(stored);
      this.send({ threadId, event: { type: "title_changed", title } });
      this.threadsChanged();
    } catch {
      // The title it had stays.
    }
  }

  stop(threadId: string): void {
    const run = this.runs.get(threadId);
    if (!run) {
      return;
    }
    run.controller.abort();
    this.rejectApprovals(threadId);
  }

  stopAll(): void {
    for (const threadId of this.runs.keys()) {
      this.stop(threadId);
    }
  }

  respondApproval(approvalId: string, approved: boolean, remember = false): void {
    const pending = this.approvals.get(approvalId);
    if (!pending) {
      return;
    }
    this.approvals.delete(approvalId);
    if (approved && remember && pending.key) {
      const keys = this.allowed.get(pending.threadId) ?? new Set<string>();
      keys.add(pending.key);
      this.allowed.set(pending.threadId, keys);
    }
    pending.resolve(approved);
    if (approved && remember && pending.key) {
      // Calls of the same kind that were already waiting need no answer of their own.
      for (const [otherId, other] of this.approvals) {
        if (other.threadId === pending.threadId && other.key === pending.key) {
          this.approvals.delete(otherId);
          other.resolve(true);
        }
      }
    }
  }

  /** Forget what the user allowed "always" in a thread (it was deleted, or its mode changed). */
  forgetApprovals(threadId: string): void {
    this.allowed.delete(threadId);
  }

  private requestApproval(
    threadId: string,
    run: ActiveRun,
    callId: string,
    note: string,
    emit: (event: RunEvent) => void,
    key: string | null = null,
  ): Promise<boolean> {
    if (run.controller.signal.aborted) {
      return Promise.resolve(false);
    }
    if (key && this.allowed.get(threadId)?.has(key)) {
      return Promise.resolve(true);
    }
    const approvalId = randomUUID();
    emit({
      type: "approval_requested",
      approvalId,
      callId,
      note,
      ...(key ? { canRemember: true } : {}),
    });
    this.notify({ kind: "approval", threadId, title: run.stored.thread.title, note });
    return new Promise<boolean>((resolve) => {
      this.approvals.set(approvalId, {
        threadId,
        callId,
        key,
        resolve: (approved) => {
          emit({ type: "approval_resolved", approvalId, callId, approved });
          resolve(approved);
        },
      });
    });
  }

  /** A run that ends takes what it asked the user with it: approvals and questions. */
  private rejectApprovals(threadId: string): void {
    for (const [approvalId, pending] of this.approvals) {
      if (pending.threadId === threadId) {
        this.approvals.delete(approvalId);
        pending.resolve(false);
      }
    }
    for (const [questionsId, pending] of this.questions) {
      if (pending.threadId === threadId) {
        this.questions.delete(questionsId);
        pending.resolve(null);
      }
    }
  }

  respondQuestions(questionsId: string, answers: string[][] | null): void {
    const pending = this.questions.get(questionsId);
    if (!pending) {
      return;
    }
    this.questions.delete(questionsId);
    pending.resolve(answers);
  }

  private askUser(
    threadId: string,
    run: ActiveRun,
    callId: string,
    questions: readonly ToolQuestion[],
    emit: (event: RunEvent) => void,
  ): Promise<string[][] | null> {
    if (run.controller.signal.aborted) {
      return Promise.resolve(null);
    }
    const questionsId = randomUUID();
    emit({ type: "questions_asked", questionsId, callId, questions: [...questions] });
    this.notify({
      kind: "approval",
      threadId,
      title: run.stored.thread.title,
      note: questions[0]?.question ?? tm("agentHasQuestion"),
    });
    return new Promise<string[][] | null>((resolve) => {
      this.questions.set(questionsId, {
        threadId,
        resolve: (answers) => {
          emit({ type: "questions_closed", questionsId, callId });
          resolve(answers);
        },
      });
    });
  }

  /** Update the saved transcript, forward the event, and save at most every 750 ms. */
  private apply(threadId: string, run: ActiveRun, messageId: string, event: RunEvent): void {
    const thread = run.stored.thread;
    thread.messages = thread.messages.map((message) =>
      message.role === "assistant" && message.id === messageId
        ? applyRunEvent(message, event)
        : message,
    );
    this.send({ threadId, event });
    if (!run.saveTimer) {
      run.saveTimer = setTimeout(() => {
        run.saveTimer = null;
        void this.store.saveThread(run.stored);
      }, SAVE_INTERVAL_MS);
    }
  }
}
