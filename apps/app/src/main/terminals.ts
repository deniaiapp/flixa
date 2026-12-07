import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import { MAX_TERMINALS, type TerminalEvent, type TerminalInfo } from "../shared/types";
import { findOnPath } from "./executables";

/** The part of a pseudoterminal process (`@lydell/node-pty`) the app uses. */
export interface PtyProcess {
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(): void;
  onData(listener: (data: string) => void): unknown;
  onExit(listener: (event: { exitCode: number }) => void): unknown;
}

export type PtySpawn = (
  file: string,
  args: string[],
  options: { name: string; cols: number; rows: number; cwd: string; env: Record<string, string> },
) => PtyProcess;

/** Output kept per terminal for a window that opens later, in characters. */
const TAIL_LIMIT = 200_000;
/** Output is sent on in batches this far apart, or sooner once a batch is this long. */
const FLUSH_MS = 8;
const FLUSH_LENGTH = 65_536;

export const TERMINAL_SIZE = { minCols: 2, maxCols: 500, minRows: 1, maxRows: 300 };

/** The shell a terminal runs: the user's own, as a login shell on macOS. */
export function shellLaunch(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  find: (names: readonly string[]) => string | null = findOnPath,
): { file: string; args: string[]; title: string } {
  if (platform === "win32") {
    const powershell = find(["pwsh.exe"]) ?? find(["powershell.exe"]);
    if (powershell) {
      return { file: powershell, args: ["-NoLogo"], title: "PowerShell" };
    }
    return { file: env["ComSpec"] ?? "cmd.exe", args: [], title: "Command Prompt" };
  }
  const file = env["SHELL"] || (platform === "darwin" ? "/bin/zsh" : "/bin/bash");
  // An app started from the Dock or Finder has a bare PATH; a login shell reads the user's.
  return { file, args: platform === "darwin" ? ["-l"] : [], title: basename(file) };
}

/** The environment of a terminal's shell: the app's, without what is only the app's. */
export function terminalEnv(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const next: Record<string, string> = {};
  for (const [name, value] of Object.entries(env)) {
    if (value !== undefined && !/^(ELECTRON_|FLIXA_APP_)/i.test(name)) {
      next[name] = value;
    }
  }
  return { ...next, TERM: "xterm-256color", COLORTERM: "truecolor", TERM_PROGRAM: "flixa-app" };
}

interface Session {
  info: TerminalInfo;
  pty: PtyProcess;
  /** The end of everything the shell has written. */
  tail: string;
  /** How many characters the shell has written in all. */
  written: number;
  /** Output not yet sent to the window. */
  pending: string;
  timer: ReturnType<typeof setTimeout> | null;
}

/**
 * The shells of the terminal panel: one pseudoterminal each, in a folder of a project.
 * They live in the main process and outlive the panel, which only shows them.
 */
export class TerminalManager {
  private readonly sessions = new Map<string, Session>();

  constructor(
    /** Loads the pseudoterminal library on first use; it is a native module. */
    private readonly loadSpawn: () => Promise<PtySpawn>,
    private readonly emit: (event: TerminalEvent) => void,
  ) {}

  list(): TerminalInfo[] {
    return [...this.sessions.values()].map((session) => session.info);
  }

  async open(input: {
    projectId: string;
    folder: string;
    cols: number;
    rows: number;
  }): Promise<TerminalInfo> {
    if (this.sessions.size >= MAX_TERMINALS) {
      throw new Error(`Close a terminal first: ${MAX_TERMINALS} are open.`);
    }
    let spawn: PtySpawn;
    try {
      spawn = await this.loadSpawn();
    } catch (error) {
      throw new Error(
        `The terminal is not available in this build (${error instanceof Error ? error.message : String(error)}).`,
        { cause: error },
      );
    }
    const shell = shellLaunch();
    const pty = spawn(shell.file, shell.args, {
      name: "xterm-256color",
      cols: input.cols,
      rows: input.rows,
      cwd: input.folder,
      env: terminalEnv(),
    });
    const info: TerminalInfo = {
      id: randomUUID(),
      projectId: input.projectId,
      folder: input.folder,
      title: shell.title,
    };
    const session: Session = { info, pty, tail: "", written: 0, pending: "", timer: null };
    this.sessions.set(info.id, session);
    pty.onData((data) => this.receive(session, data));
    pty.onExit(({ exitCode }) => {
      if (this.sessions.get(info.id) !== session) {
        return;
      }
      this.flush(session);
      this.sessions.delete(info.id);
      this.emit({ kind: "exit", id: info.id, exitCode });
    });
    return info;
  }

  /** What the shell wrote last, and where that ends in all it has written. */
  read(id: string): { data: string; end: number } {
    const session = this.get(id);
    return { data: session.tail, end: session.written };
  }

  write(id: string, data: string): void {
    this.get(id).pty.write(data);
  }

  resize(id: string, cols: number, rows: number): void {
    try {
      this.get(id).pty.resize(cols, rows);
    } catch {
      // The shell ended between the window's resize and this call.
    }
  }

  /** End a terminal's shell. The window hears of it as an exit. */
  close(id: string): void {
    const session = this.sessions.get(id);
    if (!session) {
      return;
    }
    this.flush(session);
    this.sessions.delete(id);
    try {
      session.pty.kill();
    } catch {
      // Already gone.
    }
    this.emit({ kind: "exit", id, exitCode: 0 });
  }

  closeProject(projectId: string): void {
    // Deleting from a Map while going over it is safe.
    for (const session of this.sessions.values()) {
      if (session.info.projectId === projectId) {
        this.close(session.info.id);
      }
    }
  }

  /** End the shells that were started in a folder (a worktree about to be deleted). */
  closeFolder(folder: string): void {
    for (const session of this.sessions.values()) {
      if (session.info.folder === folder) {
        this.close(session.info.id);
      }
    }
  }

  dispose(): void {
    for (const id of this.sessions.keys()) {
      this.close(id);
    }
  }

  private get(id: string): Session {
    const session = this.sessions.get(id);
    if (!session) {
      throw new Error("That terminal has ended.");
    }
    return session;
  }

  private receive(session: Session, data: string): void {
    session.pending += data;
    if (session.pending.length >= FLUSH_LENGTH) {
      this.flush(session);
    } else {
      session.timer ??= setTimeout(() => this.flush(session), FLUSH_MS);
    }
  }

  private flush(session: Session): void {
    if (session.timer) {
      clearTimeout(session.timer);
      session.timer = null;
    }
    const data = session.pending;
    if (!data) {
      return;
    }
    session.pending = "";
    const offset = session.written;
    session.written += data.length;
    session.tail = (session.tail + data).slice(-TAIL_LIMIT);
    this.emit({ kind: "data", id: session.info.id, data, offset });
  }
}
