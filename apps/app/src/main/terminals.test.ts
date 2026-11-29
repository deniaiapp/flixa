import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_TERMINALS, type TerminalEvent } from "../shared/types";
import { shellLaunch, terminalEnv, TerminalManager, type PtyProcess } from "./terminals";

class FakePty implements PtyProcess {
  written: string[] = [];
  size: [number, number] | null = null;
  killed = false;
  private data: ((data: string) => void) | null = null;
  private exit: ((event: { exitCode: number }) => void) | null = null;

  write(data: string): void {
    this.written.push(data);
  }
  resize(cols: number, rows: number): void {
    this.size = [cols, rows];
  }
  kill(): void {
    this.killed = true;
  }
  onData(listener: (data: string) => void): void {
    this.data = listener;
  }
  onExit(listener: (event: { exitCode: number }) => void): void {
    this.exit = listener;
  }
  print(text: string): void {
    this.data?.(text);
  }
  end(exitCode: number): void {
    this.exit?.({ exitCode });
  }
}

function setup() {
  const ptys: FakePty[] = [];
  const events: TerminalEvent[] = [];
  const spawned: Array<{ cwd: string; cols: number; rows: number }> = [];
  const manager = new TerminalManager(
    async () => (_file, _args, options) => {
      const pty = new FakePty();
      ptys.push(pty);
      spawned.push({ cwd: options.cwd, cols: options.cols, rows: options.rows });
      return pty;
    },
    (event) => events.push(event),
  );
  const open = (projectId = "p1", folder = "/work/app") =>
    manager.open({ projectId, folder, cols: 80, rows: 24 });
  return { manager, ptys, events, spawned, open };
}

describe("TerminalManager", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("starts a shell in the folder and passes input and size on", async () => {
    const { manager, ptys, spawned, open } = setup();
    const info = await open();
    expect(spawned).toEqual([{ cwd: "/work/app", cols: 80, rows: 24 }]);
    expect(manager.list()).toEqual([info]);
    manager.write(info.id, "ls\r");
    manager.resize(info.id, 120, 30);
    expect(ptys[0]?.written).toEqual(["ls\r"]);
    expect(ptys[0]?.size).toEqual([120, 30]);
  });

  it("sends output in batches, each with its place in all the shell wrote", async () => {
    const { manager, ptys, events, open } = setup();
    const info = await open();
    ptys[0]?.print("one ");
    ptys[0]?.print("two");
    expect(events).toEqual([]);
    vi.advanceTimersByTime(20);
    ptys[0]?.print("!");
    vi.advanceTimersByTime(20);
    expect(events).toEqual([
      { kind: "data", id: info.id, data: "one two", offset: 0 },
      { kind: "data", id: info.id, data: "!", offset: 7 },
    ]);
    expect(manager.read(info.id)).toEqual({ data: "one two!", end: 8 });
  });

  it("keeps only the end of a long output for a window that opens later", async () => {
    const { manager, ptys, open } = setup();
    const info = await open();
    ptys[0]?.print("a".repeat(150_000));
    ptys[0]?.print("b".repeat(150_000));
    vi.advanceTimersByTime(20);
    const { data, end } = manager.read(info.id);
    expect(end).toBe(300_000);
    expect(data).toHaveLength(200_000);
    expect(data.endsWith("b")).toBe(true);
  });

  it("forgets a shell that ends, after sending what it wrote last", async () => {
    const { manager, ptys, events, open } = setup();
    const info = await open();
    ptys[0]?.print("bye");
    ptys[0]?.end(3);
    expect(events).toEqual([
      { kind: "data", id: info.id, data: "bye", offset: 0 },
      { kind: "exit", id: info.id, exitCode: 3 },
    ]);
    expect(manager.list()).toEqual([]);
    expect(() => manager.write(info.id, "x")).toThrow("has ended");
  });

  it("ends the shells of a closed terminal and of a removed project", async () => {
    const { manager, ptys, events, open } = setup();
    const first = await open("p1");
    await open("p2");
    await open("p1");
    manager.close(first.id);
    // The library reports the exit too; it is told once.
    ptys[0]?.end(1);
    expect(events).toEqual([{ kind: "exit", id: first.id, exitCode: 0 }]);
    manager.closeProject("p1");
    expect(ptys.map((pty) => pty.killed)).toEqual([true, false, true]);
    expect(manager.list().map((info) => info.projectId)).toEqual(["p2"]);
    manager.dispose();
    expect(ptys[1]?.killed).toBe(true);
  });

  it("refuses more terminals than the limit, and says when the library does not load", async () => {
    const { open } = setup();
    for (let count = 0; count < MAX_TERMINALS; count++) {
      await open();
    }
    await expect(open()).rejects.toThrow("Close a terminal first");

    const broken = new TerminalManager(
      async () => {
        throw new Error("no binary for this platform");
      },
      () => undefined,
    );
    await expect(
      broken.open({ projectId: "p1", folder: "/work", cols: 80, rows: 24 }),
    ).rejects.toThrow("not available in this build (no binary for this platform)");
  });
});

describe("shellLaunch", () => {
  it("prefers PowerShell on Windows and falls back to the command prompt", () => {
    const find = (names: readonly string[]) =>
      names.includes("powershell.exe") ? "C:\\ps\\powershell.exe" : null;
    expect(shellLaunch("win32", {}, find)).toEqual({
      file: "C:\\ps\\powershell.exe",
      args: ["-NoLogo"],
      title: "PowerShell",
    });
    expect(shellLaunch("win32", { ComSpec: "C:\\cmd.exe" }, () => null)).toEqual({
      file: "C:\\cmd.exe",
      args: [],
      title: "Command Prompt",
    });
  });

  it("runs the user's shell elsewhere, as a login shell on macOS", () => {
    expect(shellLaunch("darwin", { SHELL: "/opt/homebrew/bin/fish" })).toEqual({
      file: "/opt/homebrew/bin/fish",
      args: ["-l"],
      title: "fish",
    });
    expect(shellLaunch("darwin", {})).toEqual({ file: "/bin/zsh", args: ["-l"], title: "zsh" });
    expect(shellLaunch("linux", {})).toEqual({ file: "/bin/bash", args: [], title: "bash" });
  });
});

describe("terminalEnv", () => {
  it("leaves out the app's own variables and names the terminal", () => {
    expect(
      terminalEnv({
        PATH: "/usr/bin",
        ELECTRON_RUN_AS_NODE: "1",
        FLIXA_APP_DATA_DIR: "/tmp/x",
        EMPTY: undefined,
      }),
    ).toEqual({
      PATH: "/usr/bin",
      TERM: "xterm-256color",
      COLORTERM: "truecolor",
      TERM_PROGRAM: "flixa-app",
    });
  });
});
