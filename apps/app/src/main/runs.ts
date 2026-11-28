import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyRunEvent, deriveThreadTitle } from "../shared/reducer";
import { Attachments } from "./attachments";
import type {
  AssistantMessage,
  ImageAttachment,
  Project,
  QueuedMessage,
  RunEvent,
  RunStatus,
  ThreadEvent,
  UserMessage,
} from "../shared/types";
import type { ProviderRegistry } from "./providers/registry";
import { errorMessage, type Provider, type RunContext } from "./providers/types";
import { cleanTitle, TITLE_TIMEOUT_MS } from "./titles";
import type { Store, StoredThread } from "./store";

const SAVE_INTERVAL_MS = 750;

interface ActiveRun {
  controller: AbortController;
  stored: StoredThread;
  saveTimer: ReturnType<typeof setTimeout> | null;
}

interface PendingApproval {
  threadId: string;
  callId: string;
  resolve: (approved: boolean) => void;
}

/** Something the user may want to hear about while the window is in the background. */
export type RunNotice =
  | { kind: "finished"; threadId: string; title: string; status: Exclude<RunStatus, "running"> }
  | { kind: "approval"; threadId: string; title: string; note: string };

/** Starts, streams, stops, and saves agent runs; one run per thread at a time. */
export class RunManager {
  private readonly runs = new Map<string, ActiveRun>();
  private readonly approvals = new Map<string, PendingApproval>();
  /** Follow-ups sent while a thread was running. In memory only. */
  private readonly queues = new Map<string, QueuedMessage[]>();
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
    if (!this.runs.has(threadId)) {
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

  removeQueued(threadId: string, messageId: string): void {
    this.setQueue(
      threadId,
      this.queued(threadId).filter((message) => message.id !== messageId),
    );
  }

  /** Send one queued message now. The rest stay queued behind it. */
  async sendQueued(threadId: string, messageId: string): Promise<void> {
    if (this.runs.has(threadId)) {
      throw new Error("This thread is already running.");
    }
    const message = this.queued(threadId).find((candidate) => candidate.id === messageId);
    if (!message) {
      return;
    }
    await this.start(threadId, message.text, message.images ?? []);
    this.removeQueued(threadId, messageId);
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

  isRunning(threadId: string): boolean {
    return this.runs.has(threadId);
  }

  async start(threadId: string, text: string, images: ImageAttachment[] = []): Promise<void> {
    const prompt = text.trim();
    if (!prompt && images.length === 0) {
      throw new Error("The message is empty.");
    }
    if (this.runs.has(threadId)) {
      throw new Error("This thread is already running.");
    }
    const stored = await this.store.getThread(threadId);
    if (!stored) {
      throw new Error("Thread not found.");
    }
    const project = (await this.store.listProjects()).find(
      (candidate) => candidate.id === stored.thread.projectId,
    );
    if (!project) {
      throw new Error("The thread's project was removed.");
    }
    const provider = await this.providers.get(stored.thread.provider);

    const now = Date.now();
    const userMessage: UserMessage = {
      id: randomUUID(),
      role: "user",
      text: prompt,
      createdAt: now,
      ...(images.length > 0 ? { images } : {}),
    };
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
    const isFirstMessage = thread.messages.length === 0;
    if (isFirstMessage) {
      thread.title = deriveThreadTitle(prompt || "Image");
      this.autoTitles.set(threadId, thread.title);
    }
    thread.messages = [...thread.messages, userMessage, assistant];
    thread.updatedAt = now;

    const run: ActiveRun = { controller: new AbortController(), stored, saveTimer: null };
    this.runs.set(threadId, run);
    await this.store.saveThread(stored);
    this.send({ threadId, event: { type: "run_started", userMessage, message: assistant } });
    this.threadsChanged();
    if (isFirstMessage && prompt) {
      void this.nameThread(stored, provider, prompt, project);
    }

    const emit = (event: RunEvent) => this.apply(threadId, run, assistant.id, event);
    const runImages = await this.attachments.load(threadId, images);
    const imageRefs = this.attachments.refs(threadId);
    imageRefs.add(runImages);
    // Where the provider's own conversation list stood, so a rewind can cut back to here.
    emit({
      type: "checkpoint",
      stateMark: (stored.state.flixaItems ?? stored.state.apiMessages ?? []).length,
    });
    // After a rewind, an agent's new session gets the kept conversation ahead of the message.
    const carryOver = stored.state.carryOver;
    const context: RunContext = {
      thread: { ...thread },
      project,
      prompt: carryOver ? `${carryOver}\n${prompt}` : prompt,
      images: runImages,
      imageRefs,
      state: stored.state,
      signal: run.controller.signal,
      emit,
      suggestTitle: (title) => void this.retitle(stored, cleanTitle(title)),
      requestApproval: (callId, note) => this.requestApproval(threadId, run, callId, note, emit),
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
    void provider
      .run(context)
      .then(
        async (outcome) => {
          stored.state = { ...outcome.state };
          // The agent has the earlier conversation now.
          delete stored.state.carryOver;
          finalStatus = outcome.status;
          await snapshotAfter();
          emit({ type: "run_finished", status: outcome.status });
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
        stored.thread.updatedAt = Date.now();
        void this.store.saveThread(stored).finally(() => this.threadsChanged());
        // A completed run sends the oldest queued follow-up; a stopped or failed one waits.
        const next = finalStatus === "completed" ? this.queued(threadId)[0] : undefined;
        if (next) {
          void this.sendQueued(threadId, next.id).catch(() => undefined);
        } else if (finalStatus !== "cancelled") {
          this.notify({
            kind: "finished",
            threadId,
            title: stored.thread.title,
            status: finalStatus,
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

  respondApproval(approvalId: string, approved: boolean): void {
    const pending = this.approvals.get(approvalId);
    if (!pending) {
      return;
    }
    this.approvals.delete(approvalId);
    pending.resolve(approved);
  }

  private requestApproval(
    threadId: string,
    run: ActiveRun,
    callId: string,
    note: string,
    emit: (event: RunEvent) => void,
  ): Promise<boolean> {
    if (run.controller.signal.aborted) {
      return Promise.resolve(false);
    }
    const approvalId = randomUUID();
    emit({ type: "approval_requested", approvalId, callId, note });
    this.notify({ kind: "approval", threadId, title: run.stored.thread.title, note });
    return new Promise<boolean>((resolve) => {
      this.approvals.set(approvalId, {
        threadId,
        callId,
        resolve: (approved) => {
          emit({ type: "approval_resolved", approvalId, callId, approved });
          resolve(approved);
        },
      });
    });
  }

  private rejectApprovals(threadId: string): void {
    for (const [approvalId, pending] of this.approvals) {
      if (pending.threadId === threadId) {
        this.approvals.delete(approvalId);
        pending.resolve(false);
      }
    }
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
