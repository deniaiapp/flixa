import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve, sep } from "node:path";
import { isRecord } from "../util";
import { homeFolder, type SearchScope } from "./scope";

/**
 * The sandbox for the agent's shell commands: a command can read what the user can read
 * but the user's secrets (`defaultHiddenPaths`, and the paths the user adds), and change
 * (write, delete, rename) only the workspace, a temp folder of its own, and the folders
 * the user names. The network is restricted when the user says so (`network`).
 *
 * On Windows this is `flixa-sandbox.exe` (`native/sandbox-windows`): the command runs at
 * low integrity, the folders it may change are labelled low, and the secrets medium with
 * "no read up". Keeping it off the network takes filters an administrator installs once
 * (`flixa-sandbox net-install`). Other systems have no sandbox yet.
 *
 * The user turns it on in their own settings (`~/.flixa/settings.json`):
 *
 *   { "sandbox": { "enabled": true, "writePaths": ["D:\\caches\\pnpm-store"], "network": "local" } }
 *
 * `hidePaths` adds folders or files a command may not read; `hideDefaults: false` drops
 * the default list.
 *
 * A project's settings are not read for this: a repository must not be able to switch
 * the sandbox off or widen it. And it fails closed: when it is on but cannot be had (no
 * helper, another system, no network filters for a `network` that needs them), commands
 * do not run until the user changes the settings.
 */

export const SANDBOX_HELPER_ENV = "FLIXA_SANDBOX_HELPER";

/**
 * The helper a client's build put beside its bundle (`native/sandbox-windows/stage.mjs`):
 * `<folder>/native/win32-<arch>/flixa-sandbox.exe`, the x64 one on an Arm computer
 * without its own (Windows runs it emulated). In an Electron archive, the unpacked copy:
 * a program cannot be started from inside `app.asar`. Undefined when there is none.
 */
export function bundledSandboxHelper(folder: string): string | undefined {
  if (process.platform !== "win32") {
    return undefined;
  }
  const unpacked = folder.replace(/([\\/])app\.asar(?=[\\/]|$)/, "$1app.asar.unpacked");
  return [...new Set([process.arch, "x64"])]
    .map((cpu) => join(unpacked, "native", `win32-${cpu}`, "flixa-sandbox.exe"))
    .find((path) => existsSync(path));
}

/**
 * What a sandboxed command may reach on the network: everything (`allow`, the default),
 * this machine's own addresses only (`local`: dev servers, local databases, and also
 * any local proxy), or nothing (`deny`).
 */
export type SandboxNetwork = "allow" | "local" | "deny";

const NETWORK_SETTINGS: readonly SandboxNetwork[] = ["allow", "local", "deny"];

export interface SandboxSettings {
  enabled: boolean;
  /** Folders a command may change beside the workspace. Absolute paths. */
  writePaths: string[];
  network: SandboxNetwork;
  /** Folders and files a command may not read beside the default ones. Absolute paths. */
  hidePaths: string[];
  /** Whether the default secrets (`defaultHiddenPaths`) are hidden. On unless turned off. */
  hideDefaults: boolean;
}

/**
 * Where the user's secrets usually are on Windows: keys and tokens of SSH, GnuPG, the
 * clouds, Kubernetes, Docker, git, npm and GitHub CLI; Flixa's own (its credentials,
 * sessions and MCP settings); the profiles of Chromium browsers (cookies, saved
 * passwords); Discord and Bitwarden. Firefox is not among them: its sandboxed content
 * processes read parts of the profile. A path that does not exist is left out later.
 */
export function defaultHiddenPaths(
  home: string,
  folders: { appData?: string; localAppData?: string } = {},
): string[] {
  const appData = folders.appData ?? join(home, "AppData", "Roaming");
  const localAppData = folders.localAppData ?? join(home, "AppData", "Local");
  return [
    join(home, ".ssh"),
    join(home, ".gnupg"),
    join(appData, "gnupg"),
    join(home, ".aws"),
    join(home, ".azure"),
    join(home, ".config", "gcloud"),
    join(home, ".kube"),
    join(home, ".docker"),
    join(home, ".git-credentials"),
    join(home, ".netrc"),
    join(home, ".npmrc"),
    join(appData, "GitHub CLI"),
    join(home, ".flixa"),
    join(localAppData, "Google", "Chrome", "User Data"),
    join(localAppData, "Microsoft", "Edge", "User Data"),
    join(localAppData, "BraveSoftware", "Brave-Browser", "User Data"),
    join(appData, "discord"),
    join(appData, "Bitwarden"),
  ];
}

/** True when one path is the other or inside it (Windows paths: case does not count). */
function overlaps(left: string, right: string): boolean {
  const a = resolve(left).toLowerCase();
  const b = resolve(right).toLowerCase();
  const inside = (child: string, parent: string) =>
    child === parent || child.startsWith(parent.endsWith(sep) ? parent : parent + sep);
  return inside(a, b) || inside(b, a);
}

/** A command as the sandbox runs it. */
export interface SandboxedInvocation {
  executable: string;
  args: string[];
  /** Variables the command gets beside the process's own. */
  env: Record<string, string>;
}

export interface CommandSandbox {
  /** The folders a sandboxed command may change. */
  readonly writePaths: readonly string[];
  /** The folders and files a sandboxed command may not read (the ones that exist). */
  readonly hiddenPaths: readonly string[];
  /** What a sandboxed command may reach on the network. */
  readonly network: SandboxNetwork;
  /**
   * The command to start in place of `executable args`. Throws when the sandbox is on but
   * cannot be had, with what the user can do about it.
   */
  wrap(executable: string, args: readonly string[]): SandboxedInvocation;
}

export interface CommandSandboxOptions {
  scope?: SearchScope;
  /** Folders beside the workspace that the agent works in (additional workspace roots). */
  additionalRoots?: readonly string[];
  /** Where `flixa-sandbox.exe` is, over everything else (tests). */
  helperPath?: string;
  /**
   * The helper that came with the client (`bundledSandboxHelper`), for when
   * `FLIXA_SANDBOX_HELPER` does not name one.
   */
  bundledHelper?: string;
  /** The settings, for a caller that has them; read from the user's file when unset. */
  settings?: SandboxSettings;
}

/** The user's sandbox settings. Off when there are none or the file cannot be read. */
export function loadSandboxSettings(scope: SearchScope = {}): SandboxSettings {
  const off: SandboxSettings = {
    enabled: false,
    writePaths: [],
    network: "allow",
    hidePaths: [],
    hideDefaults: true,
  };
  let parsed: unknown;
  try {
    parsed = JSON.parse(
      readFileSync(join(homeFolder(scope), ".flixa", "settings.json"), "utf-8").replace(
        /^\uFEFF/,
        "",
      ),
    );
  } catch {
    return off;
  }
  const sandbox = isRecord(parsed) ? parsed["sandbox"] : undefined;
  if (!isRecord(sandbox) || sandbox["enabled"] !== true) {
    return off;
  }
  // A relative path would mean a different folder in every project.
  const absolute = (value: unknown) =>
    (Array.isArray(value) ? value : [])
      .filter((path): path is string => typeof path === "string" && isAbsolute(path))
      .map((path) => resolve(path));
  const network = sandbox["network"];
  return {
    enabled: true,
    writePaths: absolute(sandbox["writePaths"]),
    hidePaths: absolute(sandbox["hidePaths"]),
    hideDefaults: sandbox["hideDefaults"] !== false,
    // A value that is not one of the three (a typo) is taken as the strictest: the user
    // meant to restrict something.
    network:
      network === undefined
        ? "allow"
        : (NETWORK_SETTINGS.find((setting) => setting === network) ?? "deny"),
  };
}

/**
 * The sandbox for a workspace's commands, or null when the user has not turned it on.
 * The first command labels the folders it may change, which walks them once; later
 * commands find the label and go on.
 */
export function createCommandSandbox(
  workspaceRoot: string,
  options: CommandSandboxOptions = {},
): CommandSandbox | null {
  const settings = options.settings ?? loadSandboxSettings(options.scope);
  if (!settings.enabled) {
    return null;
  }
  const root = resolve(workspaceRoot);
  // A temp folder of the workspace's own: build tools write there, and the user's own
  // temp folder holds what other programs put in it.
  const temp = join(
    tmpdir(),
    "flixa-sandbox",
    createHash("sha256").update(root.toLowerCase()).digest("hex").slice(0, 16),
  );
  const writePaths = [
    ...new Set([
      root,
      ...(options.additionalRoots ?? []).map((path) => resolve(path)),
      temp,
      ...settings.writePaths,
    ]),
  ];
  // What the command may change is not hidden too: the two labels would undo each other.
  const home = homeFolder(options.scope);
  const hiddenPaths = [
    ...new Set([
      ...(settings.hideDefaults
        ? defaultHiddenPaths(
            home,
            options.scope?.home
              ? {}
              : { appData: process.env["APPDATA"], localAppData: process.env["LOCALAPPDATA"] },
          )
        : []),
      ...settings.hidePaths,
    ]),
  ].filter((path) => existsSync(path) && !writePaths.some((write) => overlaps(path, write)));
  const helper =
    options.helperPath ?? (process.env[SANDBOX_HELPER_ENV]?.trim() || options.bundledHelper || "");
  const unavailable =
    process.platform !== "win32"
      ? "the sandbox is only available on Windows for now"
      : !helper
        ? `this build has no sandbox helper (set ${SANDBOX_HELPER_ENV} to a flixa-sandbox.exe)`
        : !existsSync(helper)
          ? `the sandbox helper is not at ${helper}`
          : null;
  const network = settings.network;
  let granted = false;

  return {
    writePaths,
    hiddenPaths,
    network,
    wrap(executable, args) {
      if (unavailable) {
        throw new Error(
          `The sandbox is on, but ${unavailable}. Commands do not run without it; set "sandbox.enabled" to false in ~/.flixa/settings.json to run them unsandboxed.`,
        );
      }
      const existing = writePaths.filter((path) => path === temp || existsSync(path));
      if (!granted) {
        if (network !== "allow") {
          // The helper refuses such a command without the filters too; this says why,
          // and what to do, once.
          const status = spawnSync(helper, ["net-status"], {
            encoding: "utf-8",
            windowsHide: true,
          });
          if (status.status !== 0) {
            // The helper says it in one line.
            const found = (status.stdout || status.stderr || status.error?.message || "")
              .trim()
              .split(/\r?\n/)[0]
              ?.replace(/^flixa-sandbox: /, "");
            throw new Error(
              `The sandbox is to keep commands off the network ("sandbox.network": "${network}"), but cannot: ${found || "the network filters were not found"}. Install the filters once, as administrator: "${helper}" net-install. Or set "sandbox.network" to "allow" in ~/.flixa/settings.json.`,
            );
          }
        }
        mkdirSync(temp, { recursive: true });
        // Apart from the command, so that labelling a large tree for the first time is
        // not cut short by the command's time limit.
        const result = spawnSync(
          helper,
          [
            "grant",
            ...existing.flatMap((path) => ["--write", path]),
            ...hiddenPaths.flatMap((path) => ["--hide", path]),
          ],
          { encoding: "utf-8", windowsHide: true },
        );
        if (result.status !== 0) {
          throw new Error(
            `The sandbox could not be set up: ${(result.stderr || result.error?.message || "unknown error").trim()}`,
          );
        }
        granted = true;
      }
      return {
        executable: helper,
        // The helper passes what follows `--` on as it is: the quoting stays the one
        // Node gives these arguments for the program they are for.
        args: ["run", "--cwd", root, "--network", network, "--", executable, ...args],
        env: { TEMP: temp, TMP: temp },
      };
    },
  };
}

/** What a failed sandboxed command's result says, so the agent knows what it ran in. */
export function sandboxNote(sandbox: CommandSandbox): string {
  const network = {
    allow: "",
    local: "It can reach this machine's own addresses (localhost) but not the network.",
    deny: "It cannot reach the network, localhost included.",
  }[sandbox.network];
  const reach =
    sandbox.network === "allow"
      ? "a local service (an SSH or signing agent)"
      : "the network or a local service (a package registry, an SSH or signing agent)";
  return [
    sandbox.hiddenPaths.length
      ? `This command ran in a sandbox: it can read anything but the user's secrets (${sandbox.hiddenPaths.join(", ")}), and change only`
      : "This command ran in a sandbox: it can read anything, but change only",
    `${sandbox.writePaths.join(", ")}.`,
    ...(network ? [network] : []),
    `If it failed because it must write elsewhere (a package manager's cache or store, a global configuration) or reach ${reach}, run it again with run_outside_sandbox: true; the user is asked first.`,
  ].join(" ");
}
