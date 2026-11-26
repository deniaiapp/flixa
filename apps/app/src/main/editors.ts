import { spawn } from "node:child_process";
import { shell } from "electron";
import type { EditorInfo } from "../shared/types";
import { findOnPath } from "./executables";

export const FILE_MANAGER_ID = "file-manager";

interface EditorSpec extends EditorInfo {
  /** Command-line launcher name, without extension. */
  command: string;
}

const EDITORS: readonly EditorSpec[] = [
  { id: "vscode", label: "VS Code", command: "code" },
  { id: "vscode-insiders", label: "VS Code Insiders", command: "code-insiders" },
  { id: "cursor", label: "Cursor", command: "cursor" },
  { id: "windsurf", label: "Windsurf", command: "windsurf" },
  { id: "zed", label: "Zed", command: "zed" },
  { id: "vscodium", label: "VSCodium", command: "codium" },
];

function fileManagerLabel(): string {
  if (process.platform === "darwin") return "Finder";
  return process.platform === "win32" ? "File Explorer" : "File manager";
}

function findLauncher(command: string): string | null {
  return process.platform === "win32"
    ? findOnPath([`${command}.exe`, `${command}.cmd`])
    : findOnPath([command]);
}

/** The file manager, then every known editor whose launcher is on PATH. */
export function listEditors(): EditorInfo[] {
  return [
    { id: FILE_MANAGER_ID, label: fileManagerLabel() },
    ...EDITORS.filter((editor) => findLauncher(editor.command) !== null).map(({ id, label }) => ({
      id,
      label,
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

/** Open a folder in the file manager or in one of the editors from `listEditors`. */
export async function openFolderIn(folder: string, editorId: string): Promise<void> {
  if (editorId === FILE_MANAGER_ID) {
    const failure = await shell.openPath(folder);
    if (failure) {
      throw new Error(failure);
    }
    return;
  }
  const editor = EDITORS.find((candidate) => candidate.id === editorId);
  const launcher = editor ? findLauncher(editor.command) : null;
  if (!editor || !launcher) {
    throw new Error("That editor was not found on PATH.");
  }
  const launch = editorCommand(launcher, folder);
  if (!launch) {
    throw new Error(`${editor.label} cannot open a path that contains " or %.`);
  }
  await new Promise<void>((resolve, reject) => {
    const child = spawn(launch.command, launch.args, {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
      windowsVerbatimArguments: launch.verbatim,
    });
    child.once("error", reject);
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });
}
