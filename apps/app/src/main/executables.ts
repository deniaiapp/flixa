import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join, normalize } from "node:path";

/** How to start a command-line program: the executable plus arguments placed before ours. */
export interface Launch {
  command: string;
  args: string[];
  /** Extra environment (running a `.js` entry point with Electron as Node.js). */
  env?: Record<string, string>;
}

/** The value of `name` in `env`; Windows reads names in any case. */
function envValue(
  env: NodeJS.ProcessEnv,
  name: string,
  platform: NodeJS.Platform,
): string | undefined {
  if (platform !== "win32") {
    return env[name];
  }
  const upper = name.toUpperCase();
  const key = Object.keys(env).find((existing) => existing.toUpperCase() === upper);
  return key === undefined ? undefined : env[key];
}

/**
 * A value the user typed, as a shell would have passed it: a leading `~` is the home
 * folder, and on Windows `%NAME%` is that variable (left as typed when it is not set).
 * Nothing else is touched, so `$` in a key or password stays as it is. Without this a
 * program is given `%USERPROFILE%\.claude` as a folder relative to where it runs.
 */
export function expandEnvValue(
  value: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
): string {
  let expanded =
    platform === "win32"
      ? value.replace(
          /%([^%=\s]+)%/g,
          (whole, name: string) => envValue(env, name, platform) ?? whole,
        )
      : value;
  if (
    expanded === "~" ||
    expanded.startsWith("~/") ||
    (platform === "win32" && expanded.startsWith("~\\"))
  ) {
    const home =
      envValue(env, platform === "win32" ? "USERPROFILE" : "HOME", platform) || homedir();
    expanded = home + expanded.slice(1);
  }
  return expanded;
}

/**
 * Set for every agent program the app starts, under the variables the user gives the
 * agent: `DO_NOT_TRACK=1`, which many command-line tools take as "send no usage data"
 * (consoledonottrack.com). It is beside each agent's own documented switches, not in
 * their place, and reaches the agents the app knows no switch for (the user's ACP agents).
 */
export const AGENT_PRIVACY_ENV: Readonly<Record<string, string>> = { DO_NOT_TRACK: "1" };

/**
 * `base` with each of `layers` set over it, the last one winning. Windows takes variable
 * names in any case, so there a name replaces the one spelled differently (`PATH` over
 * `Path`) instead of standing beside it. Values are expanded (`expandEnvValue`) against
 * what is set before them.
 */
export function mergeEnv(
  base: NodeJS.ProcessEnv,
  layers: ReadonlyArray<Readonly<Record<string, string | undefined>> | undefined>,
  platform: NodeJS.Platform = process.platform,
): NodeJS.ProcessEnv {
  const merged: NodeJS.ProcessEnv = { ...base };
  for (const layer of layers) {
    for (const [name, value] of Object.entries(layer ?? {})) {
      if (platform === "win32") {
        const upper = name.toUpperCase();
        for (const existing of Object.keys(merged)) {
          if (existing !== name && existing.toUpperCase() === upper) {
            delete merged[existing];
          }
        }
      }
      merged[name] = value === undefined ? value : expandEnvValue(value, merged, platform);
    }
  }
  return merged;
}

function pathDirs(env: NodeJS.ProcessEnv): string[] {
  return (env["PATH"] ?? env["Path"] ?? "").split(delimiter).filter(Boolean);
}

/** First file named one of `names` on PATH. */
export function findOnPath(
  names: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  for (const dir of pathDirs(env)) {
    for (const name of names) {
      const candidate = join(dir, name);
      if (existsSync(candidate)) {
        return candidate;
      }
    }
  }
  return null;
}

/** Run a JavaScript entry point with this Electron binary acting as Node.js. */
export function nodeLaunch(script: string, env: Record<string, string> = {}): Launch {
  return {
    command: process.execPath,
    args: [script],
    env: { ...env, ELECTRON_RUN_AS_NODE: "1" },
  };
}

/**
 * The JavaScript entry point a Windows `.cmd` shim runs, read from the shim itself, with
 * the `NODE_PATH` it sets. npm keeps the package next to the shim, but pnpm and other
 * installers keep it elsewhere and only the shim says where: it holds a line such as
 * `node "%~dp0\..\global\…\node_modules\@openai\codex\bin\codex.js" %*`.
 */
export function readCmdShim(shim: string): { script: string; nodePath?: string } | null {
  let text: string;
  try {
    text = readFileSync(shim, "utf8");
  } catch {
    return null;
  }
  const dir = dirname(shim);
  const expand = (value: string) => value.replace(/%~?dp0%?\\?/gi, `${dir}\\`);
  for (const match of text.matchAll(/"([^"\r\n]+\.[cm]?js)"/gi)) {
    const script = normalize(expand(match[1] ?? ""));
    if (existsSync(script)) {
      // The first assignment is the one made when NODE_PATH is not already set.
      const nodePath = /SET "NODE_PATH=([^"%\r\n]+)"/i.exec(text)?.[1];
      return nodePath ? { script, nodePath } : { script };
    }
  }
  return null;
}

/**
 * Resolve a CLI installed globally with npm, pnpm, or a similar tool. On Windows these
 * install a `.cmd` shim that cannot be spawned without a shell, so the package's JavaScript
 * entry point is run with Electron as Node.js instead: the one next to the shim (npm), or
 * the one the shim names (pnpm).
 */
export function resolveCli(options: {
  /** User-configured path (empty for auto-detect). */
  configured: string;
  /** Executable names without extension, e.g. `codex`. */
  name: string;
  /** npm package and its bin script, e.g. `@openai/codex` + `bin/codex.js`. */
  npmPackage?: { name: string; bin: string };
  env?: NodeJS.ProcessEnv;
}): Launch | null {
  const configured = options.configured.trim();
  if (configured) {
    if (!existsSync(configured)) {
      return null;
    }
    return /\.(c|m)?js$/.test(configured)
      ? nodeLaunch(configured)
      : { command: configured, args: [] };
  }
  const env = options.env ?? process.env;
  if (process.platform !== "win32") {
    const found = findOnPath([options.name], env);
    return found ? { command: found, args: [] } : null;
  }
  const exe = findOnPath([`${options.name}.exe`], env);
  if (exe) {
    return { command: exe, args: [] };
  }
  const shim = findOnPath([`${options.name}.cmd`], env);
  if (shim && options.npmPackage) {
    const script = join(
      dirname(shim),
      "node_modules",
      ...options.npmPackage.name.split("/"),
      options.npmPackage.bin,
    );
    if (existsSync(script)) {
      return nodeLaunch(script);
    }
  }
  if (shim) {
    const target = readCmdShim(shim);
    if (target) {
      return nodeLaunch(target.script, target.nodePath ? { NODE_PATH: target.nodePath } : {});
    }
  }
  return null;
}

export function describeLaunch(launch: Launch): string {
  return launch.env?.["ELECTRON_RUN_AS_NODE"] ? (launch.args[0] ?? launch.command) : launch.command;
}
