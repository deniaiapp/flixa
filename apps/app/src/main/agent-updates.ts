import { existsSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, posix, win32 } from "node:path";
import {
  AGENT_PROGRAM_IDS,
  BUILTIN_PROVIDER_LABELS,
  type AgentProgram,
  type AgentProgramId,
  type AgentUpdatesState,
  type BuiltinProviderId,
  type Settings,
  type UpdateError,
} from "../shared/types";
import { AGENT_PRIVACY_ENV, findOnPath, mergeEnv, type Launch } from "./executables";
import { runToEnd, type InstallerLaunch } from "./install";
import { launchCommand } from "./providers/acp";
import { ACP_PRESETS } from "./providers/acp-agents";
import { claudeUsageEnv, findClaude } from "./providers/claude-code";
import type { EnvSource } from "./providers/types";
import { compareVersions, parseVersion } from "./updates";

/**
 * The versions of the coding agents on this computer, the newest ones there are, and the
 * agents' own updates. A check asks the place each agent's versions are published (the npm
 * registry, Antigravity's release manifest, Grok Build itself) and sends nothing but the
 * package's name. An update runs only on the user's click: the package manager the agent was
 * installed with, else the agent's own update command. The app downloads nothing itself.
 */

const REGISTRY = "https://registry.npmjs.org/-/package/";
/** Where Antigravity's own install script reads the newest version. */
const ANTIGRAVITY_MANIFESTS =
  "https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/";
const LOOKUP_TIMEOUT_MS = 15_000;
const VERSION_TIMEOUT_MS = 15_000;

interface AgentSpec {
  provider: BuiltinProviderId;
  label: string;
  /** Its name on PATH. */
  program: string;
  /** The npm packages it comes in, the current one first; none for Antigravity. */
  packages: readonly string[];
  /** The path set in Settings; empty means PATH. */
  configured: (settings: Settings) => string;
  /** Its own update command, for a program that is not from a package manager for Node.js. */
  updater: readonly string[] | null;
}

export const AGENT_SPECS: Readonly<Record<AgentProgramId, AgentSpec>> = {
  codex: {
    provider: "codex",
    label: BUILTIN_PROVIDER_LABELS.codex,
    program: "codex",
    packages: ["@openai/codex"],
    configured: (settings) => settings.codexPath,
    updater: ["update"],
  },
  "claude-code": {
    provider: "claude-code",
    label: BUILTIN_PROVIDER_LABELS["claude-code"],
    program: "claude",
    packages: ["@anthropic-ai/claude-code"],
    configured: (settings) => settings.claudeCodePath,
    updater: ["update"],
  },
  antigravity: {
    provider: "antigravity",
    label: BUILTIN_PROVIDER_LABELS.antigravity,
    program: "agy",
    packages: [],
    configured: (settings) => settings.antigravityPath,
    updater: ["update"],
  },
  opencode: {
    provider: "opencode",
    label: BUILTIN_PROVIDER_LABELS.opencode,
    program: "opencode",
    // Version 2 moved to a package of its own; `opencode-ai` stays at version 1.
    packages: ["@opencode/cli", "opencode-ai"],
    configured: (settings) => settings.agentPaths.opencode ?? "",
    updater: ["upgrade"],
  },
  grok: {
    provider: "grok",
    label: BUILTIN_PROVIDER_LABELS.grok,
    program: "grok",
    packages: ["@xai-official/grok"],
    configured: (settings) => settings.agentPaths.grok ?? "",
    updater: ["update"],
  },
  pi: {
    provider: "pi",
    label: BUILTIN_PROVIDER_LABELS.pi,
    program: "pi",
    packages: ["@earendil-works/pi-coding-agent"],
    configured: () => "",
    updater: ["update", "--self"],
  },
  "pi-acp": {
    provider: "pi",
    label: "pi-acp",
    program: "pi-acp",
    packages: ["pi-acp"],
    configured: (settings) => settings.agentPaths.pi ?? "",
    updater: null,
  },
};

export type PackageManager = "npm" | "pnpm" | "bun";

/** The npm package a program belongs to, and what installed it. */
export interface InstalledPackage {
  name: string;
  /** The package's folder. */
  root: string;
  /** Null for one the app does not update: a project's own copy, another package manager. */
  manager: PackageManager | null;
  /** npm: the folder its global packages are under, when it is known. */
  prefix: string | null;
}

/** The programs a Windows `.cmd` shim names, as full paths. */
function shimTargets(shim: string): string[] {
  let text: string;
  try {
    text = readFileSync(shim, "utf8");
  } catch {
    return [];
  }
  const dir = win32.dirname(shim);
  return [...text.matchAll(/"([^"\r\n]*node_modules[^"\r\n]*)"/gi)]
    .map((match) => match[1] ?? "")
    .filter((path) => !/^NODE_PATH=/i.test(path))
    .map((path) => win32.normalize(path.replace(/%~?dp0%?\\?/gi, () => `${dir}\\`)));
}

function realPath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/**
 * The npm package the program at `path` comes from; null for one installed another way (an
 * installer of its maker, Homebrew, WinGet). npm's is told by the launcher it puts beside
 * its global packages, so the packages of a project are never mistaken for them.
 */
export function packageOf(
  path: string,
  names: readonly string[],
  platform: NodeJS.Platform = process.platform,
): InstalledPackage | null {
  const targets = platform === "win32" && /\.cmd$/i.test(path) ? shimTargets(path) : [];
  const files = [path, realPath(path), ...targets, ...targets.map(realPath)];
  for (const file of files) {
    const text = file.replaceAll("\\", "/");
    for (const name of names) {
      const at = text.indexOf(`/node_modules/${name}/`);
      if (at < 0) {
        continue;
      }
      const root = file.slice(0, at + `/node_modules/${name}`.length);
      const above = file.slice(0, at);
      const all = files.join("\n").replaceAll("\\", "/");
      if (/\/(\.pnpm|pnpm|pnpm-global)\//i.test(all)) {
        return { name, root, manager: "pnpm", prefix: null };
      }
      if (/\/\.bun\//.test(all)) {
        return { name, root, manager: "bun", prefix: null };
      }
      const prefix =
        platform === "win32"
          ? above
          : posix.basename(above) === "lib"
            ? posix.dirname(above)
            : null;
      const shim = /[\\/]([^\\/]+?)(\.(exe|cmd|[cm]?js))?$/i.exec(path)?.[1] ?? "";
      const own =
        prefix !== null &&
        !/\/(\.yarn|yarn|\.volta)\//i.test(all) &&
        (platform === "win32"
          ? existsSync(join(prefix, `${shim}.cmd`))
          : existsSync(join(prefix, "bin", shim)));
      return { name, root, manager: own ? "npm" : null, prefix: own ? prefix : null };
    }
  }
  return null;
}

/** A word of a `cmd.exe` command line. A path cmd would read variables in is refused. */
function cmdWord(word: string): string {
  if (/["%\r\n]/.test(word)) {
    throw new Error("The update command has a path that cannot be passed on.");
  }
  return /^[A-Za-z0-9@/._=:\\-]+$/.test(word) ? word : `"${word}"`;
}

/** Start a program found on disk; a Windows `.cmd` launcher needs `cmd.exe` around it. */
function startOf(
  program: string,
  args: readonly string[],
): Pick<InstallerLaunch, "command" | "args" | "verbatim"> {
  if (!/\.cmd$/i.test(program)) {
    return { command: program, args: [...args] };
  }
  const line = [`"${program}"`, ...args.map(cmdWord)].join(" ");
  if (/["%\r\n]/.test(program)) {
    throw new Error("The update command has a path that cannot be passed on.");
  }
  return { command: "cmd.exe", args: ["/d", "/s", "/c", `"${line}"`], verbatim: true };
}

function managerArgs(manager: PackageManager, spec: string): string[] {
  return manager === "npm" ? ["install", "-g", spec] : ["add", "-g", spec];
}

/** The first version number in what `<program> --version` prints. */
export function versionIn(text: string): string | null {
  return /\b\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/.exec(text)?.[0] ?? null;
}

export function isNewer(latest: string | null, installed: string | null): boolean {
  const newest = latest ? parseVersion(latest) : null;
  const current = installed ? parseVersion(installed) : null;
  return newest !== null && current !== null && compareVersions(newest, current) > 0;
}

/** The platform's name in Antigravity's manifests, as its install script makes it. */
export function antigravityPlatform(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): string | null {
  const os = { win32: "windows", darwin: "darwin", linux: "linux" }[platform as string];
  const cpu = { x64: "amd64", arm64: "arm64" }[arch];
  return os && cpu ? `${os}_${cpu}` : null;
}

/** An installed agent, as found on disk. */
interface Found {
  id: AgentProgramId;
  path: string;
  launch: Launch;
  env: NodeJS.ProcessEnv;
  installed: InstalledPackage | null;
  version: string | null;
}

export interface AgentUpdatesOptions {
  settings: () => Promise<Settings>;
  /** The environment variables the user set for a provider. */
  env: (provider: BuiltinProviderId) => EnvSource;
  /** A thread of this provider (or of one added again for it) is at work. */
  busy: (provider: BuiltinProviderId) => Promise<boolean>;
  /** End the provider's processes, which keep the program's files open. */
  release: (provider: BuiltinProviderId) => Promise<void>;
  /** A program was replaced: what was read from the provider before may differ now. */
  updated: () => void;
  /** The state changed. */
  changed: () => void;
  fetch?: typeof fetch;
  run?: typeof runToEnd;
}

export class AgentUpdates {
  private found: Found[] | null = null;
  private readonly latest = new Map<AgentProgramId, string>();
  private readonly errors = new Map<AgentProgramId, UpdateError>();
  private readonly updating = new Set<AgentProgramId>();
  private checking: Promise<void> | null = null;
  private reading: Promise<void> | null = null;
  private checkedAt: number | null = null;
  /** Updates run one after another: two at once can get in each other's way in npm. */
  private queue: Promise<void> = Promise.resolve();

  constructor(private readonly options: AgentUpdatesOptions) {}

  state(): AgentUpdatesState {
    return {
      checking: this.checking !== null,
      checkedAt: this.checkedAt,
      programs:
        this.found?.map((found): AgentProgram => {
          const latest = this.latest.get(found.id) ?? null;
          return {
            id: found.id,
            provider: AGENT_SPECS[found.id].provider,
            label: AGENT_SPECS[found.id].label,
            version: found.version,
            latest,
            updateAvailable: isNewer(latest, found.version),
            command: this.shownCommand(found),
            updating: this.updating.has(found.id),
            error: this.errors.get(found.id) ?? null,
          };
        }) ?? null,
    };
  }

  /** Whether a program of the provider is being replaced: its agent must not start now. */
  isUpdating(provider: BuiltinProviderId): boolean {
    return [...this.updating].some((id) => AGENT_SPECS[id].provider === provider);
  }

  /** Resolves once no update of the provider's programs is under way. */
  async settled(provider: BuiltinProviderId): Promise<void> {
    while (this.isUpdating(provider)) {
      await this.queue;
    }
  }

  get anyUpdating(): boolean {
    return this.updating.size > 0;
  }

  /** Look for the installed agents and ask each for its version. No network. */
  readVersions(): Promise<void> {
    this.reading ??= this.findAll().finally(() => {
      this.reading = null;
      this.options.changed();
    });
    return this.reading;
  }

  private async findAll(): Promise<void> {
    const found = await Promise.all(AGENT_PROGRAM_IDS.map((id) => this.find(id)));
    this.found = found.filter((entry) => entry !== null);
  }

  /** Read the installed versions and look up the newest ones. */
  check(): Promise<void> {
    this.checking ??= this.runCheck().finally(() => {
      this.checking = null;
      this.options.changed();
    });
    this.options.changed();
    return this.checking;
  }

  private async runCheck(): Promise<void> {
    await this.readVersions();
    let answered = false;
    await Promise.all(
      (this.found ?? []).map(async (found) => {
        try {
          this.latest.set(found.id, await this.newest(found));
          answered = true;
        } catch {
          // Shown as unknown: a version read before may be out of date.
          this.latest.delete(found.id);
        }
      }),
    );
    if (answered || this.found?.length === 0) {
      this.checkedAt = Date.now();
    }
  }

  /** Update one agent. What went wrong is in its state. */
  update(id: AgentProgramId): Promise<void> {
    if (this.updating.has(id)) {
      return this.queue;
    }
    this.updating.add(id);
    this.errors.delete(id);
    this.options.changed();
    this.queue = this.queue
      .then(() => this.runUpdate(id))
      .catch((error: unknown) => {
        this.errors.set(id, {
          kind: "failed",
          message: error instanceof Error ? error.message : String(error),
        });
      })
      .finally(() => {
        this.updating.delete(id);
        this.options.changed();
      });
    return this.queue;
  }

  private async runUpdate(id: AgentProgramId): Promise<void> {
    const { provider, label } = AGENT_SPECS[id];
    const before = await this.find(id);
    if (!before) {
      throw new Error(`${label} was not found.`);
    }
    const launch = await this.updateLaunch(before);
    if (!launch) {
      throw new Error(`The app does not know how ${label} was installed. Update it by hand.`);
    }
    if (await this.options.busy(provider)) {
      this.errors.set(id, { kind: "busy" });
      return;
    }
    await this.options.release(provider);
    const result = await (this.options.run ?? runToEnd)(launch);
    const after = await this.find(id);
    if (after) {
      this.found = (this.found ?? []).map((entry) => (entry.id === id ? after : entry));
    }
    // What was started or read meanwhile belongs to the old version.
    await this.options.release(provider);
    this.options.updated();
    if (!result.ok) {
      throw new Error(result.error ?? "The update failed.");
    }
    if (after?.version === before.version && isNewer(this.latest.get(id) ?? null, before.version)) {
      this.errors.set(id, { kind: "unchanged", output: result.output });
    }
  }

  private async find(id: AgentProgramId): Promise<Found | null> {
    const spec = AGENT_SPECS[id];
    const userEnv = await this.options.env(spec.provider)();
    const env = this.processEnv(id, mergeEnv(process.env, [AGENT_PRIVACY_ENV, userEnv]));
    const configured = spec.configured(await this.options.settings()).trim();
    const names =
      process.platform === "win32"
        ? [`${spec.program}.exe`, `${spec.program}.cmd`]
        : [spec.program];
    const onPath = () => names.map((name) => findOnPath([name], env)).find(Boolean) ?? null;
    const path = configured || (id === "claude-code" ? findClaude(env) : onPath());
    if (!path || !existsSync(path)) {
      return null;
    }
    const launch = launchCommand(
      configured || (id === "claude-code" ? path : spec.program),
      [],
      env,
    );
    if (!launch) {
      return null;
    }
    const installed = packageOf(path, spec.packages);
    const found = { id, path, launch, env, installed };
    return { ...found, version: await this.version(found) };
  }

  /** What an agent's process gets here: its documented telemetry switches, as in a thread. */
  private processEnv(id: AgentProgramId, base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
    if (id === "claude-code") {
      // Without the switch that stands for all traffic: with it, there is no update either.
      return claudeUsageEnv(false, base);
    }
    if (id === "grok" || id === "opencode") {
      return { ...base, ...ACP_PRESETS[id].env };
    }
    return id === "pi" || id === "pi-acp" ? { ...base, ...ACP_PRESETS.pi.env } : base;
  }

  private async version(found: Omit<Found, "version">): Promise<string | null> {
    if (found.installed) {
      try {
        const manifest = JSON.parse(
          readFileSync(join(found.installed.root, "package.json"), "utf8"),
        ) as { version?: unknown };
        if (typeof manifest.version === "string" && parseVersion(manifest.version)) {
          return manifest.version;
        }
      } catch {
        // The program is asked instead.
      }
    }
    // pi-acp has no such switch: it would start and wait for a client.
    if (found.id === "pi-acp") {
      return null;
    }
    const { ok, output } = await this.start(found, ["--version"], VERSION_TIMEOUT_MS);
    return ok ? versionIn(output) : null;
  }

  private start(found: Omit<Found, "version">, args: readonly string[], timeoutMs: number) {
    return (this.options.run ?? runToEnd)(
      {
        command: found.launch.command,
        args: [...found.launch.args, ...args],
        env: mergeEnv(found.env, [found.launch.env]),
        shown: "",
      },
      timeoutMs,
    );
  }

  /** npm's tag to follow: Claude Code's release channel, as its own settings name it. */
  private tag(found: Found): string {
    if (found.id !== "claude-code") {
      return "latest";
    }
    const dir = found.env["CLAUDE_CONFIG_DIR"]?.trim() || join(homedir(), ".claude");
    try {
      const settings = JSON.parse(readFileSync(join(dir, "settings.json"), "utf8")) as {
        autoUpdatesChannel?: unknown;
      };
      return settings.autoUpdatesChannel === "stable" ? "stable" : "latest";
    } catch {
      return "latest";
    }
  }

  private async newest(found: Found): Promise<string> {
    if (!found.installed && found.id === "grok") {
      // Knows its own channel. It sends what `grok update` does.
      const { output } = await this.start(
        found,
        ["update", "--check", "--json"],
        LOOKUP_TIMEOUT_MS,
      );
      const line = output.split(/\r?\n/).findLast((text) => text.trim().startsWith("{")) ?? "";
      return validVersion((JSON.parse(line) as { latestVersion?: unknown }).latestVersion);
    }
    if (found.id === "antigravity") {
      const platform = antigravityPlatform();
      if (!platform) {
        throw new Error("Antigravity has no release for this computer.");
      }
      const manifest = await this.read(`${ANTIGRAVITY_MANIFESTS}${platform}.json`);
      return validVersion(manifest["version"]);
    }
    const [current, ...older] = AGENT_SPECS[found.id].packages;
    // Not from npm: OpenCode's version says which of its packages it goes with.
    const name =
      found.installed?.name ??
      (found.id === "opencode" && found.version?.startsWith("1.") ? older[0] : current) ??
      current;
    if (!name) {
      throw new Error("This agent is in no package registry.");
    }
    const tags = await this.read(`${REGISTRY}${name}/dist-tags`);
    return validVersion(tags[this.tag(found)]);
  }

  private async read(url: string): Promise<Record<string, unknown>> {
    const response = await (this.options.fetch ?? fetch)(url, {
      headers: { Accept: "application/json", "User-Agent": "flixa-app" },
      signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
    });
    if (!response.ok) {
      throw new Error(`The version could not be read (status ${response.status}).`);
    }
    return (await response.json()) as Record<string, unknown>;
  }

  /** The update command as the user would type it. */
  private shownCommand(found: Found): string | null {
    const { program, updater } = AGENT_SPECS[found.id];
    if (found.installed) {
      const { manager, name } = found.installed;
      return manager
        ? [manager, ...managerArgs(manager, `${name}@${this.tag(found)}`)].join(" ")
        : null;
    }
    return updater ? [program, ...updater].join(" ") : null;
  }

  private async updateLaunch(found: Found): Promise<InstallerLaunch | null> {
    const shown = this.shownCommand(found);
    if (!shown) {
      return null;
    }
    if (!found.installed) {
      return {
        command: found.launch.command,
        args: [...found.launch.args, ...(AGENT_SPECS[found.id].updater ?? [])],
        env: mergeEnv(found.env, [found.launch.env]),
        shown,
      };
    }
    // The package manager itself, not the agent's command: on Windows a running agent keeps
    // its own files from being replaced, also when it is the one that starts the update.
    const { manager, name, prefix } = found.installed;
    if (!manager) {
      return null;
    }
    const names = process.platform === "win32" ? [`${manager}.exe`, `${manager}.cmd`] : [manager];
    // The one beside the agent first: it is the one that installed it.
    const program =
      names.map((file) => join(dirname(found.path), file)).find((file) => existsSync(file)) ??
      names.map((file) => findOnPath([file], found.env)).find(Boolean);
    if (!program) {
      throw new Error(`${manager} was not found on PATH. Run this in a terminal: ${shown}`);
    }
    const args = managerArgs(manager, `${name}@${this.tag(found)}`);
    return {
      ...startOf(program, prefix ? [...args, "--prefix", prefix] : args),
      env: found.env,
      shown,
    };
  }
}

function validVersion(value: unknown): string {
  if (typeof value !== "string" || !parseVersion(value)) {
    throw new Error("The newest version could not be read.");
  }
  return value;
}
