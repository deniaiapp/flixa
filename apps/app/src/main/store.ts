import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  NO_PROJECT,
  NO_PROJECT_ID,
  DEFAULT_SETTINGS,
  type Project,
  type ProviderState,
  type Settings,
  type Thread,
  type ThreadSummary,
} from "../shared/types";

/** A thread as saved on disk: the UI transcript plus the provider's own conversation state. */
export interface StoredThread {
  thread: Thread;
  state: ProviderState;
}

/**
 * Plain JSON files under the app's data folder. Nothing here ever leaves the machine.
 *
 * - `settings.json`, `projects.json`
 * - `threads/<id>.json` (one file per thread)
 */
export class Store {
  private readonly threadsDir: string;
  private readonly writes = new Map<string, Promise<void>>();
  private threadCache = new Map<string, StoredThread>();
  private loadedAllThreads = false;
  private settingsUpdates: Promise<unknown> = Promise.resolve();

  constructor(private readonly root: string) {
    this.threadsDir = join(root, "threads");
  }

  async init(): Promise<void> {
    await mkdir(this.threadsDir, { recursive: true });
  }

  // ── Settings ────────────────────────────────────────────────────────────

  async getSettings(): Promise<Settings> {
    const saved = await this.readJson<Partial<Settings>>(join(this.root, "settings.json"));
    return { ...DEFAULT_SETTINGS, ...saved };
  }

  /** Called after every saved change to the settings. */
  onSettingsChanged: () => void = () => undefined;

  updateSettings(patch: Partial<Settings>): Promise<Settings> {
    return this.changeSettings(() => patch);
  }

  /**
   * Change settings based on their current values. Changes run one at a time, so two made
   * together cannot overwrite each other.
   */
  changeSettings(change: (current: Settings) => Partial<Settings>): Promise<Settings> {
    const update = this.settingsUpdates.then(async () => {
      const current = await this.getSettings();
      const next = { ...current, ...change(current) };
      await this.writeJson(join(this.root, "settings.json"), next);
      this.onSettingsChanged();
      return next;
    });
    this.settingsUpdates = update.catch(() => undefined);
    return update;
  }

  // ── Projects ────────────────────────────────────────────────────────────

  async listProjects(): Promise<Project[]> {
    return (await this.readJson<Project[]>(join(this.root, "projects.json"))) ?? [];
  }

  /**
   * A saved project, or the built-in one of threads without a project, whose scratch folder
   * is made on first use. Null when there is no such project.
   */
  async getProject(projectId: string): Promise<Project | null> {
    if (projectId === NO_PROJECT_ID) {
      const path = join(this.root, "scratch");
      await mkdir(path, { recursive: true });
      return { ...NO_PROJECT, path };
    }
    return (await this.listProjects()).find((project) => project.id === projectId) ?? null;
  }

  async addProject(path: string, name: string): Promise<Project> {
    const projects = await this.listProjects();
    const existing = projects.find((project) => project.path === path);
    if (existing) {
      return existing;
    }
    const project: Project = { id: randomUUID(), name, path, createdAt: Date.now() };
    await this.writeJson(join(this.root, "projects.json"), [...projects, project]);
    return project;
  }

  async removeProject(projectId: string): Promise<void> {
    const projects = await this.listProjects();
    await this.writeJson(
      join(this.root, "projects.json"),
      projects.filter((project) => project.id !== projectId),
    );
    for (const stored of await this.loadAllThreads()) {
      if (stored.thread.projectId === projectId) {
        await this.deleteThread(stored.thread.id);
      }
    }
  }

  // ── Threads ─────────────────────────────────────────────────────────────

  async listThreads(running: ReadonlySet<string>): Promise<ThreadSummary[]> {
    const all = await this.loadAllThreads();
    return all
      .map(({ thread }) => ({
        id: thread.id,
        projectId: thread.projectId,
        title: thread.title,
        provider: thread.provider,
        providerLabel: thread.providerLabel ?? thread.provider,
        model: thread.model,
        createdAt: thread.createdAt,
        updatedAt: thread.updatedAt,
        running: running.has(thread.id),
        pinned: thread.pinned === true,
        archived: thread.archived === true,
      }))
      .toSorted((a, b) => b.updatedAt - a.updatedAt);
  }

  async getThread(threadId: string): Promise<StoredThread | null> {
    if (!isSafeId(threadId)) {
      return null;
    }
    const cached = this.threadCache.get(threadId);
    if (cached) {
      return cached;
    }
    const stored = await this.readJson<StoredThread>(this.threadPath(threadId));
    if (stored) {
      this.threadCache.set(threadId, stored);
    }
    return stored;
  }

  async saveThread(stored: StoredThread): Promise<void> {
    this.threadCache.set(stored.thread.id, stored);
    await this.writeJson(this.threadPath(stored.thread.id), stored);
  }

  async deleteThread(threadId: string): Promise<void> {
    if (!isSafeId(threadId)) {
      return;
    }
    this.threadCache.delete(threadId);
    await this.enqueue(this.threadPath(threadId), () =>
      rm(this.threadPath(threadId), { force: true }),
    );
  }

  private async loadAllThreads(): Promise<StoredThread[]> {
    if (!this.loadedAllThreads) {
      const files = await readdir(this.threadsDir).catch(() => [] as string[]);
      for (const file of files) {
        const id = file.endsWith(".json") ? file.slice(0, -5) : "";
        if (isSafeId(id) && !this.threadCache.has(id)) {
          const stored = await this.readJson<StoredThread>(join(this.threadsDir, file));
          if (stored?.thread) {
            this.threadCache.set(id, stored);
          }
        }
      }
      this.loadedAllThreads = true;
    }
    return [...this.threadCache.values()];
  }

  private threadPath(threadId: string): string {
    return join(this.threadsDir, `${threadId}.json`);
  }

  // ── Files ───────────────────────────────────────────────────────────────

  private async readJson<T>(path: string): Promise<T | null> {
    try {
      return JSON.parse(await readFile(path, "utf8")) as T;
    } catch {
      return null;
    }
  }

  /** Write through a temp file and rename, one write per path at a time. */
  private writeJson(path: string, value: unknown): Promise<void> {
    const text = `${JSON.stringify(value, null, 2)}\n`;
    return this.enqueue(path, async () => {
      const temp = `${path}.${process.pid}.tmp`;
      await writeFile(temp, text, { encoding: "utf8", mode: 0o600 });
      await renameWithRetry(temp, path);
    });
  }

  private enqueue(path: string, task: () => Promise<unknown>): Promise<void> {
    const previous = this.writes.get(path) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(task);
    const settled = next.then(
      () => undefined,
      () => undefined,
    );
    this.writes.set(path, settled);
    return next.then(() => undefined);
  }
}

/**
 * Replace `to` with `from`. On Windows this fails for a moment while another program (a
 * virus scanner, an indexer) has the file open, so those errors are retried briefly.
 */
async function renameWithRetry(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await rename(from, to);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (attempt >= 5 || (code !== "EPERM" && code !== "EBUSY" && code !== "EACCES")) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, 20 * (attempt + 1)));
    }
  }
}

function isSafeId(value: string): boolean {
  return /^[A-Za-z0-9-]{1,64}$/.test(value);
}
