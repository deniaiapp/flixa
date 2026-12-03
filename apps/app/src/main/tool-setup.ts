import { execFile } from "node:child_process";
import { mergeEnv } from "./executables";
import { launchCommand } from "./providers/acp";

/** How long a program may take to say its version. */
const VERSION_TIMEOUT_MS = 10_000;

/**
 * What `<program> --version` prints: the program at the path Settings has for it, else the
 * one on PATH. Null when it is not installed or does not answer, so that setting a tool up
 * never fails on this question.
 */
export function programVersion(name: string, configured: string): Promise<string | null> {
  const launch = launchCommand(configured.trim() || name, ["--version"]);
  if (!launch) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    execFile(
      launch.command,
      launch.args,
      {
        env: mergeEnv(process.env, [launch.env]),
        timeout: VERSION_TIMEOUT_MS,
        windowsHide: true,
      },
      (error, stdout) => resolve(error || !stdout.trim() ? null : stdout.trim()),
    );
  });
}
