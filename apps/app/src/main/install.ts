import { spawn as nodeSpawn } from "node:child_process";
import { stripVTControlCharacters } from "node:util";
import { findOnPath } from "./executables";

/** How an agent's own installer is started, and the command as the user is shown it. */
export interface InstallerLaunch {
  command: string;
  args: string[];
  shown: string;
  /** The process's environment; the app's own when it is not set. */
  env?: NodeJS.ProcessEnv;
  /** Windows: `args` are quoted already (a command line for `cmd.exe`). */
  verbatim?: boolean;
}

/** The installer may take this long: it downloads a few hundred megabytes. */
const INSTALL_TIMEOUT_MS = 15 * 60_000;
/** How much of the installer's output is kept for an error message, in characters. */
const OUTPUT_TAIL = 2000;

/**
 * Anthropic's installer of Claude Code, as its documentation gives it: a script from
 * claude.ai that downloads the program, checks its checksum, and puts it in `~/.local/bin`.
 * The command is fixed; nothing of the user's or the window's goes into it.
 */
export function claudeInstaller(
  platform: NodeJS.Platform = process.platform,
  find: (names: readonly string[]) => string | null = findOnPath,
): InstallerLaunch {
  if (platform === "win32") {
    const shown = "irm https://claude.ai/install.ps1 | iex";
    return {
      command: find(["powershell.exe"]) ?? "powershell.exe",
      args: ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", shown],
      shown,
    };
  }
  const shown = "curl -fsSL https://claude.ai/install.sh | bash";
  return { command: "/bin/bash", args: ["-c", shown], shown };
}

export type InstallResult = { ok: boolean; error: string | null };

/** Run an installer to its end; what it printed last is the error when it fails. */
export async function runInstaller(
  launch: InstallerLaunch,
  timeoutMs: number = INSTALL_TIMEOUT_MS,
): Promise<InstallResult> {
  const { ok, error } = await runToEnd(launch, timeoutMs);
  return { ok, error };
}

/** Run an installer or updater, without input or a window, and keep the end of its output. */
export function runToEnd(
  launch: InstallerLaunch,
  timeoutMs: number = INSTALL_TIMEOUT_MS,
): Promise<InstallResult & { output: string }> {
  return new Promise((resolve) => {
    let output = "";
    let settled = false;
    const finish = (ok: boolean, error: string | null) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve({ ok, error, output: output.trim() });
      }
    };
    const child = nodeSpawn(launch.command, launch.args, {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      ...(launch.env ? { env: launch.env } : {}),
      ...(launch.verbatim ? { windowsVerbatimArguments: true } : {}),
    });
    const keep = (chunk: Buffer) => {
      output = stripVTControlCharacters(output + chunk.toString("utf8")).slice(-OUTPUT_TAIL);
    };
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    const timer = setTimeout(() => {
      child.kill();
      finish(false, "The installer did not finish in time.");
    }, timeoutMs);
    child.once("error", (error) => finish(false, error.message));
    child.once("close", (code) => {
      if (code === 0) {
        finish(true, null);
      } else {
        finish(false, output.trim() || `The installer ended with code ${code ?? "unknown"}.`);
      }
    });
  });
}
