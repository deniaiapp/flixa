import { spawn } from "node:child_process";
import { existsSync, lstatSync } from "node:fs";
import { delimiter, join, win32 } from "node:path";
import { shell } from "electron";
import { FILE_MANAGER_ID, TERMINAL_ID, type EditorInfo } from "../shared/types";
import { findOnPath } from "./executables";

interface EditorSpec {
  id: string;
  label: string;
  /** Command-line launcher name, without extension. */
  command: string;
  /**
   * Where its Windows installer puts the program, under %LOCALAPPDATA%, for an editor whose
   * installer does not add it to PATH.
   */
  windowsInstall?: string;
}

const EDITORS: readonly EditorSpec[] = [
  { id: "vscode", label: "VS Code", command: "code" },
  { id: "vscode-insiders", label: "VS Code Insiders", command: "code-insiders" },
  { id: "cursor", label: "Cursor", command: "cursor" },
  { id: "windsurf", label: "Windsurf", command: "windsurf" },
  { id: "zed", label: "Zed", command: "zed" },
  { id: "vscodium", label: "VSCodium", command: "codium" },
  { id: "lumen", label: "Lumen", command: "lumen", windowsInstall: "Programs/Lumen/Lumen.exe" },
];

function fileManagerLabel(): string {
  if (process.platform === "darwin") return "Finder";
  return process.platform === "win32" ? "File Explorer" : "File manager";
}

/** An editor's program where its Windows installer puts it, when it is there. */
export function installedEditor(
  windowsInstall: string | undefined,
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  exists: (path: string) => boolean = existsSync,
): string | null {
  const localAppData = env["LOCALAPPDATA"];
  if (platform !== "win32" || !windowsInstall || !localAppData) {
    return null;
  }
  const program = win32.join(localAppData, windowsInstall);
  return exists(program) ? program : null;
}

/** The editor's launcher on PATH, else the program its installer left off PATH. */
function findLauncher(editor: EditorSpec): string | null {
  const onPathLauncher =
    process.platform === "win32"
      ? findOnPath([`${editor.command}.exe`, `${editor.command}.cmd`])
      : findOnPath([editor.command]);
  return onPathLauncher ?? installedEditor(editor.windowsInstall);
}

/** How a terminal is started; the folder is also the working directory of its process. */
export interface TerminalLaunch {
  label: string;
  command: string;
  args: string[];
}

/**
 * First file named `name` on PATH, by its directory entry: a Windows app execution alias
 * (`wt.exe` of the Store's Windows Terminal) is there and starts, but cannot be opened, so
 * `existsSync` does not see it.
 */
function onPath(name: string): string | null {
  for (const dir of (process.env["PATH"] ?? "").split(delimiter).filter(Boolean)) {
    const candidate = join(dir, name);
    try {
      lstatSync(candidate);
      return candidate;
    } catch {
      // Not in this directory.
    }
  }
  return null;
}

const LINUX_TERMINALS = [
  "x-terminal-emulator",
  "gnome-terminal",
  "konsole",
  "xfce4-terminal",
  "kitty",
  "alacritty",
  "foot",
  "xterm",
];

/**
 * The system's terminal, started in `folder`. On Windows and Linux the folder is only the
 * working directory of the process, never an argument: Windows Terminal reads `;` in its
 * arguments as a command separator, and cmd.exe cannot quote every path.
 */
export function terminalLaunch(
  folder: string,
  platform: NodeJS.Platform = process.platform,
  find: (name: string) => string | null = onPath,
  env: NodeJS.ProcessEnv = process.env,
): TerminalLaunch | null {
  if (platform === "darwin") {
    return { label: "Terminal", command: "/usr/bin/open", args: ["-a", "Terminal", folder] };
  }
  if (platform !== "win32") {
    for (const name of LINUX_TERMINALS) {
      const command = find(name);
      if (command) {
        return { label: "Terminal", command, args: [] };
      }
    }
    return null;
  }
  const windowsTerminal = find("wt.exe");
  if (windowsTerminal) {
    return { label: "Windows Terminal", command: windowsTerminal, args: ["-d", "."] };
  }
  // A console program started from this app would get no console of its own to read from;
  // `start` gives it a new one. The shell is named, not given by path: nothing to quote.
  const shellName = ["pwsh.exe", "powershell.exe"].find((name) => find(name) !== null);
  return {
    label: shellName ? "PowerShell" : "Command Prompt",
    command: env["ComSpec"] ?? "cmd.exe",
    args: ["/d", "/c", "start", "", shellName ?? "cmd.exe"],
  };
}

/** The file manager, the terminal, then every known editor that is installed. */
export function listEditors(): EditorInfo[] {
  const terminal = terminalLaunch("");
  return [
    { id: FILE_MANAGER_ID, label: fileManagerLabel(), kind: "files" },
    ...(terminal ? [{ id: TERMINAL_ID, label: terminal.label, kind: "terminal" as const }] : []),
    ...EDITORS.filter((editor) => findLauncher(editor) !== null).map(({ id, label }) => ({
      id,
      label,
      kind: "editor" as const,
    })),
  ];
}

/**
 * How to start a launcher with one folder argument. A Windows `.cmd` launcher only runs
 * through cmd.exe, where `"` and `%` cannot be quoted safely, so such paths are refused.
 */
export function editorCommand(
  launcher: string,
  folder: string,
): { command: string; args: string[]; verbatim: boolean } | null {
  if (!/\.cmd$/i.test(launcher)) {
    return { command: launcher, args: [folder], verbatim: false };
  }
  if (/["%]/.test(`${launcher}${folder}`)) {
    return null;
  }
  return {
    command: process.env["ComSpec"] ?? "cmd.exe",
    args: ["/d", "/s", "/c", `""${launcher}" "${folder}""`],
    verbatim: true,
  };
}

/** Start a program that outlives the app, without waiting for it. */
function startDetached(
  command: string,
  args: string[],
  options: { cwd?: string; hidden: boolean; verbatim?: boolean },
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      detached: true,
      stdio: "ignore",
      windowsHide: options.hidden,
      windowsVerbatimArguments: options.verbatim ?? false,
    });
    child.once("error", reject);
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });
}

/**
 * Open a folder in the file manager, the terminal, or one of the editors from
 * `listEditors`.
 */
export async function openFolderIn(folder: string, editorId: string): Promise<void> {
  if (editorId === FILE_MANAGER_ID) {
    const failure = await shell.openPath(folder);
    if (failure) {
      throw new Error(failure);
    }
    return;
  }
  if (editorId === TERMINAL_ID) {
    const terminal = terminalLaunch(folder);
    if (!terminal) {
      throw new Error("No terminal was found on PATH.");
    }
    await startDetached(terminal.command, terminal.args, { cwd: folder, hidden: false });
    return;
  }
  const editor = EDITORS.find((candidate) => candidate.id === editorId);
  const launcher = editor ? findLauncher(editor) : null;
  if (!editor || !launcher) {
    throw new Error("That editor was not found.");
  }
  const launch = editorCommand(launcher, folder);
  if (!launch) {
    throw new Error(`${editor.label} cannot open a path that contains " or %.`);
  }
  await startDetached(launch.command, launch.args, { hidden: true, verbatim: launch.verbatim });
}
