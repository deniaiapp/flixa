import { tm } from "../messages";
import { approvalKey } from "./approval-key";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { readFile } from "node:fs/promises";
import { delimiter, join } from "node:path";
import type {
  ModelInfo,
  PermissionMode,
  Query,
  SDKMessage,
  SDKUserMessage,
  SettingSource,
  SlashCommand as ClaudeSlashCommand,
} from "@anthropic-ai/claude-agent-sdk";
import { completeStringArguments, CORE_TOOLS } from "@deniai/flixa-core";
import { createNodeToolHost } from "@deniai/flixa-core/node";
import { claudeContextParts } from "./context-parts";
import { toolInputText } from "./tool-input";
import { claudePlanUsage, claudeUsage, currentUsage, mergeUsage } from "./usage";
import type {
  AgentCommand,
  ClaudeCodeHarness,
  AgentUsage,
  ApprovalLevel,
  BackgroundTask,
  ModelOption,
  ProviderId,
  ProviderStatus,
} from "../../shared/types";
import type { RunImage } from "../attachments";
import { AGENT_PRIVACY_ENV, mergeEnv } from "../executables";
import { buildAgentInstructions } from "../prompts";
import { FLIXA_APPROVAL_MODES } from "./approval";
import {
  createFlixaToolServer,
  FLIXA_MCP_SERVER,
  FLIXA_TOOL_PREFIX,
  flixaToolName,
} from "./claude-flixa-tools";
import {
  claudeInstaller,
  runInstaller,
  type InstallerLaunch,
  type InstallResult,
} from "../install";
import { cleanTitle, TITLE_INSTRUCTIONS, titleRequest } from "../titles";
import {
  errorMessage,
  NO_ENV,
  type EnvSource,
  type Provider,
  type ProviderHost,
  type RunContext,
  type RunOutcome,
  type SteerMessage,
  type TitleRequest,
} from "./types";

/** Starts a Claude Code session (the SDK's `query`). */
export type StartQuery = typeof import("@anthropic-ai/claude-agent-sdk").query;

/** Claude Code's alias for its light model, which writes thread titles. */
const LIGHT_MODEL = "haiku";

/**
 * Environment that turns off Claude Code's own telemetry, error reporting, and other
 * non-essential traffic for the sessions this app starts. This is the default; see
 * `claudeCodeEnv` for what the user's opt-in changes.
 */
export const CLAUDE_CODE_PRIVACY_ENV: Readonly<Record<string, string>> = {
  ...AGENT_PRIVACY_ENV,
  DISABLE_TELEMETRY: "1",
  DISABLE_ERROR_REPORTING: "1",
  DISABLE_BUG_COMMAND: "1",
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
};

/** The switches the "Allow Claude Code telemetry" setting leaves out. Error reporting stays off. */
const TELEMETRY_SWITCHES = [
  ...Object.keys(AGENT_PRIVACY_ENV),
  "DISABLE_TELEMETRY",
  "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC",
];

/** The environment of a Claude Code process this app starts. */
export function claudeCodeEnv(
  allowTelemetry: boolean,
  base: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const privacy = Object.entries(CLAUDE_CODE_PRIVACY_ENV).filter(
    ([key]) => !(allowTelemetry && TELEMETRY_SWITCHES.includes(key)),
  );
  return { ...base, ...Object.fromEntries(privacy), CLAUDE_AGENT_SDK_CLIENT_APP: "flixa-app" };
}

/** The switch that stands for the others, and for every request Claude Code can do without. */
const NONESSENTIAL_TRAFFIC = "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC";

/**
 * The environment of the process that only reads the plan's usage. With
 * `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC`, Claude Code does not ask Anthropic for it
 * and answers with no limits, so this one process goes without that switch and with the
 * ones it stands for, each by its own name. A user who set the switch for the app or the
 * provider keeps it, and gets the limits Claude Code sends with its replies alone.
 */
export function claudeUsageEnv(
  allowTelemetry: boolean,
  base: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const env = claudeCodeEnv(allowTelemetry, base);
  const own = Object.keys(base).some(
    (key) => key.toUpperCase() === NONESSENTIAL_TRAFFIC && Boolean(base[key]),
  );
  if (!own) {
    delete env[NONESSENTIAL_TRAFFIC];
  }
  return { ...env, DISABLE_AUTOUPDATER: "1" };
}

const PERMISSION_MODES: Readonly<Record<ApprovalLevel, PermissionMode>> = {
  // Every tool asks through canUseTool unless the user's Claude settings allow it.
  manual: "default",
  // Edits run; commands ask.
  safe: "acceptEdits",
  // Claude Code's classifier approves or denies, and asks when unsure.
  auto: "auto",
  full: "bypassPermissions",
};

/** Effort levels of the Claude Agent SDK. Unset keeps Claude Code's own setting. */
const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
type Effort = (typeof EFFORTS)[number];

function isEffort(value: string | undefined): value is Effort {
  return EFFORTS.includes(value as Effort);
}

/** Shown when Claude Code cannot be asked for its models (not installed, or too slow). */
const FALLBACK_MODELS: ModelOption[] = [
  { id: "default", label: "Default (Claude Code settings)" },
  { id: "opus", label: "Claude Opus" },
  { id: "sonnet", label: "Claude Sonnet" },
  { id: "haiku", label: "Claude Haiku" },
].map((model) => ({ ...model, efforts: [...EFFORTS] }));

/** How long to wait for Claude Code to start and answer before showing the fallback list. */
const MODEL_LIST_TIMEOUT_MS = 15_000;
/** A list older than this is read again in the background the next time it is shown. */
const MODEL_LIST_MAX_AGE_MS = 10 * 60_000;

/**
 * Commands of Claude Code's that act on its own terminal interface, or on what this app
 * has a control for (the model, the effort, the thread's name): left out of the menu.
 */
const TERMINAL_ONLY_COMMANDS = new Set([
  "clear",
  "color",
  "config",
  "effort",
  "fast",
  "focus",
  "heapdump",
  "model",
  "output-style",
  "rename",
]);

/** Claude Code's command list as the message box shows it. */
export function claudeCommands(listed: readonly ClaudeSlashCommand[]): AgentCommand[] {
  const seen = new Set<string>();
  const commands: AgentCommand[] = [];
  for (const command of listed) {
    // Two rows can share a name (a user's command and Claude Code's own): one is shown.
    if (
      command.name.startsWith("_") ||
      TERMINAL_ONLY_COMMANDS.has(command.name) ||
      seen.has(command.name)
    ) {
      continue;
    }
    seen.add(command.name);
    commands.push({
      name: command.name,
      description: command.description,
      ...(command.argumentHint ? { argumentHint: command.argumentHint } : {}),
    });
  }
  return commands;
}

/**
 * Claude Code's own model list as picker rows, named in full: `Claude Opus 5.5`, not
 * `Opus`. The default row says which model it stands for. Ids stay Claude Code's
 * (`opus`, `claude-fable-5-2`), so threads saved with an alias keep their model.
 */
export function claudeModelOptions(models: readonly ModelInfo[]): ModelOption[] {
  return models.map((model) => {
    const isDefault = model.value === "default";
    // The default row's description starts with the model it resolves to ("Opus 5.5 · Best
    // for…"). So does every row's when Claude Code names models by family alone ("Opus"),
    // as it does with non-essential traffic turned off.
    const [first = "", ...rest] = model.description.split(" · ");
    const named = rest.length > 0 && (isDefault || first.startsWith(model.displayName));
    const efforts = model.supportedEffortLevels?.filter(isEffort);
    return {
      id: model.value,
      label: isDefault
        ? named
          ? `Default (Claude ${first})`
          : model.displayName
        : `Claude ${named ? first : model.displayName}`,
      description: (named ? rest.join(" · ") : model.description) || undefined,
      ...(efforts && efforts.length > 0 ? { efforts } : {}),
    };
  });
}

/**
 * The effort a model starts at when nothing else names one: medium wherever the model
 * accepts it, as for Flixa's models, else its first level.
 */
export function startingEffort(efforts: readonly string[] | undefined): string | undefined {
  return efforts?.includes("medium") ? "medium" : efforts?.[0];
}

/** The parts of Claude Code's settings that decide the effort of a session. */
export interface ClaudeEffortSettings {
  model?: string;
  effortLevel?: string;
  maxEffortLevel?: string;
  modelSettings?: Record<string, { effortLevel?: string; maxEffortLevel?: string } | undefined>;
}

/** The effort settings in one of Claude Code's settings files; none when it cannot be read. */
export async function readEffortSettings(file: string): Promise<ClaudeEffortSettings> {
  try {
    const parsed: unknown = JSON.parse(await readFile(file, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as ClaudeEffortSettings)
      : {};
  } catch {
    return {};
  }
}

/**
 * Settings with those of a source that goes over them, the way Claude Code merges its
 * sources: `over` wins setting by setting, and within `modelSettings` model by model.
 */
export function mergeEffortSettings(
  under: ClaudeEffortSettings,
  over: ClaudeEffortSettings,
): ClaudeEffortSettings {
  const modelSettings: NonNullable<ClaudeEffortSettings["modelSettings"]> = {};
  for (const source of [under.modelSettings, over.modelSettings]) {
    for (const [model, settings] of Object.entries(isRecord(source) ? source : {})) {
      modelSettings[model] = { ...modelSettings[model], ...settings };
    }
  }
  return {
    model: over.model ?? under.model,
    effortLevel: over.effortLevel ?? under.effortLevel,
    maxEffortLevel: over.maxEffortLevel ?? under.maxEffortLevel,
    modelSettings,
  };
}

/**
 * The effort Claude Code's settings give `model` (`default` follows the `model` setting):
 * `CLAUDE_CODE_EFFORT_LEVEL`, then the model's own `modelSettings` entry, then
 * `effortLevel`, capped by `maxEffortLevel`. Undefined when nothing is configured: Claude
 * Code then uses the model's own default, which only a session reports.
 */
export function resolveConfiguredEffort(
  settings: ClaudeEffortSettings,
  model: string,
  env: NodeJS.ProcessEnv = process.env,
): Effort | undefined {
  const name = model === "default" ? settings.model : model;
  // Settings key models by canonical name (`claude-opus-5-5`); the picker uses aliases (`opus`).
  const perModel = name
    ? Object.entries(settings.modelSettings ?? {}).find(
        ([key]) => key === name || key.includes(name) || name.includes(key),
      )?.[1]
    : undefined;
  const configured = [
    env["CLAUDE_CODE_EFFORT_LEVEL"],
    perModel?.effortLevel,
    settings.effortLevel,
  ].find(isEffort);
  if (!configured) {
    return undefined;
  }
  const cap = [perModel?.maxEffortLevel, settings.maxEffortLevel].find(isEffort);
  return cap && EFFORTS.indexOf(configured) > EFFORTS.indexOf(cap) ? cap : configured;
}

/** What the provider says when the user has no Claude Code: the app does not ship one. */
export const CLAUDE_NOT_FOUND =
  "Claude Code was not found. Install it (npm i -g @anthropic-ai/claude-code, or the installer at claude.com/claude-code) or set its path in Settings.";

/**
 * The user's Claude Code: `claude` on PATH, else where its installers put it. Its own
 * installer uses `~/.local/bin`, which is not always on PATH (and never on the PATH of an
 * app started from the macOS Dock, like Homebrew's folders). On Windows npm puts a `.cmd`
 * shim on PATH, which cannot be started without a shell; the program is in the package
 * beside it.
 */
export function findClaude(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
  platform: NodeJS.Platform = process.platform,
): string | null {
  const windows = platform === "win32";
  const name = windows ? "claude.exe" : "claude";
  const dirs = (env["PATH"] ?? env["Path"] ?? "").split(delimiter).filter(Boolean);
  for (const dir of dirs) {
    if (existsSync(join(dir, name))) {
      return join(dir, name);
    }
    if (windows && existsSync(join(dir, "claude.cmd"))) {
      const packaged = join(dir, "node_modules", "@anthropic-ai", "claude-code", "bin", name);
      if (existsSync(packaged)) {
        return packaged;
      }
    }
  }
  const known = [
    join(home, ".local", "bin"),
    ...(platform === "darwin" ? ["/opt/homebrew/bin", "/usr/local/bin"] : []),
  ];
  return known.map((dir) => join(dir, name)).find((candidate) => existsSync(candidate)) ?? null;
}

/**
 * Drives the Claude Code agent through the Claude Agent SDK. Claude Code runs its own
 * tools and uses its own sign-in (Claude subscription or API key from `claude /login`);
 * this app only shows the transcript and answers permission prompts.
 */
export class ClaudeCodeProvider implements Provider {
  readonly id: ProviderId;
  label: string;
  readonly kind = "agent" as const;
  /** Model id -> the effort a session reported when this app set none. Kept for the app's run. */
  private readonly observedEffort = new Map<string, Effort>();

  /** Claude Code's model list, once read, and the read in progress. */
  private models: { options: ModelOption[]; readAt: number; startedWith: string } | null = null;
  private modelsRead: Promise<ModelOption[]> | null = null;
  /** The plan limits Claude Code last reported: with a reply, or when asked. */
  private rateLimits: AgentUsage | null = null;
  /** The read of the plan's usage in progress. */
  private usageRead: Promise<void> | null = null;
  private host: ProviderHost | null = null;
  /** Thread id -> its Claude Code process: for one turn, or for as long as it has background tasks. */
  private readonly sessions = new Map<string, LiveSession>();

  constructor(
    private readonly configuredPath: () => Promise<string>,
    /** The user's opt-in to Claude Code's own telemetry. */
    private readonly allowTelemetry: () => Promise<boolean> = async () => false,
    /** How a run's session is started; tests give one that plays a script. */
    private readonly loadQuery: () => Promise<StartQuery> = async () =>
      (await import("@anthropic-ai/claude-agent-sdk")).query,
    /** Which provider this is (Claude Code can be added again), and the user's variables for it. */
    identity: {
      id?: ProviderId;
      label?: string;
      env?: EnvSource;
      /** Whose tools and rules a session runs with; Claude Code's own unless set. */
      harness?: () => Promise<ClaudeCodeHarness>;
      /** Looks for the user's Claude Code; tests give their own. */
      find?: (env: NodeJS.ProcessEnv) => string | null;
      /** Runs Claude Code's installer; tests give their own. */
      runInstaller?: (launch: InstallerLaunch) => Promise<InstallResult>;
    } = {},
  ) {
    this.id = identity.id ?? "claude-code";
    this.label = identity.label ?? "Claude Code";
    this.userEnv = identity.env ?? NO_ENV;
    this.find = identity.find ?? findClaude;
    this.harness = identity.harness ?? (async () => "claude-code");
    this.runInstaller = identity.runInstaller ?? runInstaller;
  }

  private readonly runInstaller: (launch: InstallerLaunch) => Promise<InstallResult>;

  private readonly find: (env: NodeJS.ProcessEnv) => string | null;
  private readonly harness: () => Promise<ClaudeCodeHarness>;

  private readonly userEnv: EnvSource;

  /** This app's environment with the user's variables for this provider over it. */
  private async baseEnv(): Promise<NodeJS.ProcessEnv> {
    return mergeEnv(process.env, [await this.userEnv()]);
  }

  /** The environment of a process: the app's privacy switches stay over the user's variables. */
  private async processEnv(): Promise<NodeJS.ProcessEnv> {
    return claudeCodeEnv(await this.allowTelemetry(), await this.baseEnv());
  }

  /** What decides which models a process lists. */
  private async startedWith(): Promise<string> {
    return JSON.stringify([
      await this.allowTelemetry(),
      await this.userEnv(),
      await this.findExecutable(),
    ]);
  }

  /** The path set in Settings, else the user's Claude Code where it is found; null without one. */
  private async findExecutable(): Promise<string | null> {
    const configured = (await this.configuredPath()).trim();
    return configured || this.find(await this.baseEnv());
  }

  /**
   * The Claude Code to start. The app ships none (the Agent SDK's own copy is left out of
   * the installers, and never used from the source tree either), so without one it fails.
   */
  private async executable(): Promise<string> {
    const found = await this.findExecutable();
    if (!found) {
      throw new Error(CLAUDE_NOT_FOUND);
    }
    return found;
  }

  /**
   * Install Claude Code with Anthropic's own installer, on the user's click. The app only
   * starts it: what is downloaded, and from where, is the installer's.
   */
  async install(): Promise<InstallResult> {
    this.installing ??= this.runInstaller(claudeInstaller()).finally(() => {
      this.installing = null;
    });
    const result = await this.installing;
    if (result.ok && !(await this.findExecutable())) {
      return {
        ok: false,
        error: "The installer finished, but Claude Code was not found. Set its path in Settings.",
      };
    }
    this.restart();
    return result;
  }

  private installing: Promise<InstallResult> | null = null;

  restart(): void {
    this.models = null;
    // Another configuration may be another account.
    this.rateLimits = null;
  }

  /**
   * The claude.ai plan's limits as Claude Code last reported them: with its replies, and
   * in its usage answer (`readPlanUsage`), asked for at the end of each turn and, with
   * `refresh`, now. Without a read there are none before the first turn since the app
   * started, and there are none at all with an API key.
   */
  async planUsage(options?: { refresh?: boolean }): Promise<AgentUsage | null> {
    if (options?.refresh) {
      await this.readPlanUsage();
    }
    return currentUsage(this.rateLimits);
  }

  private noteRateLimits(message: SDKMessage): void {
    if (message.type === "rate_limit_event") {
      this.rateLimits = mergeUsage(this.rateLimits, claudeUsage(message.rate_limit_info));
    }
  }

  async status(): Promise<ProviderStatus> {
    const configured = (await this.configuredPath()).trim();
    if (configured && !existsSync(configured)) {
      return { state: "unavailable", detail: tm("claudeNotFoundAt", { path: configured }) };
    }
    const path = await this.findExecutable();
    if (!path) {
      return {
        state: "unavailable",
        detail: tm("claudeNotFound"),
        install: claudeInstaller().shown,
      };
    }
    return {
      state: "ready",
      detail: tm("claudeReady", { path }),
    };
  }

  /**
   * The default effort shown for a model: what Claude Code's settings say (user settings,
   * plus the project's when one is in view), else what the last session without an
   * effort of ours reported for that model, else the app's starting effort. Every model
   * with effort levels so has a level to show, never an unnamed "model default".
   */
  async listModels(context?: { projectPath?: string }): Promise<ModelOption[]> {
    const settings = await this.effortSettings(context?.projectPath);
    const env = await this.baseEnv();
    return (await this.modelOptions()).map((model) => ({
      ...model,
      defaultEffort:
        resolveConfiguredEffort(settings, model.id, env) ??
        this.observedEffort.get(model.id) ??
        startingEffort(model.efforts),
    }));
  }

  /**
   * The models Claude Code offers this account. The first read waits for Claude Code;
   * later ones answer from memory and refresh in the background once the list is old.
   */
  private async modelOptions(): Promise<ModelOption[]> {
    // Claude Code lists more models with its telemetry allowed, and another account (set
    // through the variables) has its own, so a change of either starts a new list.
    if (this.models && this.models.startedWith !== (await this.startedWith())) {
      this.models = null;
    }
    if (this.models) {
      if (Date.now() - this.models.readAt > MODEL_LIST_MAX_AGE_MS) {
        void this.readModels();
      }
      return this.models.options;
    }
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<ModelOption[]>((resolve) => {
      timer = setTimeout(() => resolve(FALLBACK_MODELS), MODEL_LIST_TIMEOUT_MS);
    });
    try {
      return await Promise.race([this.readModels(), timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Claude Code's slash commands and skills in a project, as a session there has them.
   * Asked of a process that gets no prompt, so no tokens are spent, and kept for a while.
   */
  async listCommands(context?: { projectPath?: string }): Promise<AgentCommand[]> {
    const flixa = (await this.harness()) === "flixa";
    const key = JSON.stringify([context?.projectPath ?? null, flixa, await this.startedWith()]);
    const known = this.commands.get(key);
    if (known && Date.now() - known.readAt < MODEL_LIST_MAX_AGE_MS) {
      return known.commands;
    }
    let timer: NodeJS.Timeout | undefined;
    try {
      const { query } = await import("@anthropic-ai/claude-agent-sdk");
      const session = query({
        prompt: noPrompt(),
        options: {
          ...(context?.projectPath ? { cwd: context.projectPath } : {}),
          pathToClaudeCodeExecutable: await this.executable(),
          // What a session of the thread loads: the project's commands only with Claude
          // Code's own tools and rules.
          settingSources: flixa ? ["user"] : ["user", "project", "local"],
          env: await this.processEnv(),
        },
      });
      try {
        const listed = await Promise.race([
          session.supportedCommands(),
          new Promise<null>((resolve) => {
            timer = setTimeout(() => resolve(null), MODEL_LIST_TIMEOUT_MS);
          }),
        ]);
        if (!listed) {
          return known?.commands ?? [];
        }
        const commands = claudeCommands(listed);
        this.commands.set(key, { commands, readAt: Date.now() });
        return commands;
      } finally {
        session.close();
      }
    } catch {
      // Not installed, or it did not start: the menu has the app's own commands.
      return known?.commands ?? [];
    } finally {
      clearTimeout(timer);
    }
  }

  /** Command lists read so far, by what they were read with. */
  private readonly commands = new Map<string, { commands: AgentCommand[]; readAt: number }>();

  /** Ask a Claude Code process for its models. It gets no prompt, so no tokens are spent. */
  private readModels(): Promise<ModelOption[]> {
    this.modelsRead ??= (async () => {
      try {
        const { query } = await import("@anthropic-ai/claude-agent-sdk");
        const pathToClaudeCodeExecutable = await this.executable();
        const startedWith = await this.startedWith();
        const session = query({
          prompt: noPrompt(),
          options: {
            pathToClaudeCodeExecutable,
            settingSources: ["user"],
            env: await this.processEnv(),
          },
        });
        try {
          const options = claudeModelOptions(await session.supportedModels());
          if (options.length === 0) {
            return this.models?.options ?? FALLBACK_MODELS;
          }
          this.models = { options, readAt: Date.now(), startedWith };
          return options;
        } finally {
          session.close();
        }
      } catch {
        return this.models?.options ?? FALLBACK_MODELS;
      } finally {
        this.modelsRead = null;
      }
    })();
    return this.modelsRead;
  }

  /** Read with the SDK's own settings merge; no Claude Code process is started. */
  private async effortSettings(projectPath: string | undefined): Promise<ClaudeEffortSettings> {
    try {
      const { resolveSettings } = await import("@anthropic-ai/claude-agent-sdk");
      // The SDK looks for the user's settings in this app's own environment. A provider
      // pointed at another configuration folder has them there, so they are read from that
      // folder here, and the SDK adds what goes over them: the project's and the managed ones.
      const configDir =
        "CLAUDE_CONFIG_DIR" in (await this.userEnv())
          ? (await this.baseEnv())["CLAUDE_CONFIG_DIR"]?.trim()
          : undefined;
      const resolved = await resolveSettings({
        ...(projectPath ? { cwd: projectPath } : {}),
        settingSources: [
          ...(configDir ? [] : (["user"] as const)),
          ...(projectPath ? (["project", "local"] as const) : []),
        ],
      });
      return configDir
        ? mergeEffortSettings(
            await readEffortSettings(join(configDir, "settings.json")),
            resolved.effective,
          )
        : resolved.effective;
    } catch {
      return {};
    }
  }

  /**
   * One short Claude Code session on the light model: no tools, no thinking, nothing saved
   * to the session list.
   */
  async generateTitle(request: TitleRequest): Promise<string | null> {
    if (request.signal.aborted) {
      return null;
    }
    const { query } = await import("@anthropic-ai/claude-agent-sdk");
    const abortController = new AbortController();
    const abort = () => abortController.abort();
    request.signal.addEventListener("abort", abort, { once: true });
    try {
      const pathToClaudeCodeExecutable = await this.executable();
      const session = query({
        prompt: titleRequest(request.prompt),
        options: {
          cwd: request.project.path,
          model: LIGHT_MODEL,
          systemPrompt: TITLE_INSTRUCTIONS,
          tools: [],
          maxTurns: 1,
          thinking: { type: "disabled" },
          persistSession: false,
          abortController,
          pathToClaudeCodeExecutable,
          // The user's settings carry how Claude Code signs in; project ones add nothing here.
          settingSources: ["user"],
          env: await this.processEnv(),
        },
      });
      let title: string | null = null;
      for await (const message of session) {
        this.noteRateLimits(message);
        if (message.type === "result" && message.subtype === "success") {
          title = cleanTitle(message.result);
        }
      }
      return title;
    } catch {
      return null;
    } finally {
      request.signal.removeEventListener("abort", abort);
    }
  }

  connect(host: ProviderHost): void {
    this.host = host;
  }

  /**
   * One turn. Claude Code gets its messages as a stream, so that more can follow while the
   * turn runs (`steer`), and its process outlives the turn while it has background tasks:
   * when one ends, Claude Code begins a turn itself and the app shows it (`wake`).
   */
  async run(context: RunContext): Promise<RunOutcome> {
    const { thread, signal } = context;
    const key = await this.sessionKey(context);
    let session = this.sessions.get(thread.id);
    if (session && (session.key !== key || session.turn || session.finishing)) {
      // Another model, effort, approval level or folder: a new process resumes the session.
      this.close(session);
      session = undefined;
    }
    if (context.wake && !session) {
      // The process that began the turn is gone, and the turn with it.
      return { state: context.state, status: "completed" };
    }

    let end: (error?: unknown) => void = () => undefined;
    const done = new Promise<void>((resolve, reject) => {
      end = (error) => (error === undefined ? resolve() : reject(error));
    });
    // A stopped run no longer waits for it.
    done.catch(() => undefined);
    const deniedCalls = new Set<string>();
    const turn: Turn = {
      context,
      deniedCalls,
      seen: { streamed: new Set(), deniedCalls, writing: new Map(), subagentMessages: new Map() },
      currentMessageId: null,
      failure: null,
      end,
    };

    const live = session ?? (await this.open(context, key));
    live.turn = turn;
    live.releaseWaiters();
    if (!context.wake) {
      live.input.push(userMessage(context.prompt, context.images));
    }

    const stopped = new Promise<void>((resolve) => {
      signal.addEventListener("abort", () => resolve(), { once: true });
    });
    try {
      await Promise.race([done, stopped]);
    } catch (error) {
      if (!signal.aborted) {
        const detail = live.stderr.join("").trim().split(/\r?\n/).slice(-5).join("\n");
        throw new Error(detail ? `${errorMessage(error)}\n${detail}` : errorMessage(error), {
          cause: error,
        });
      }
    } finally {
      if (live.turn === turn) {
        live.turn = null;
      }
    }

    const state = { ...context.state, claudeSessionId: live.sessionId };
    if (signal.aborted) {
      // A stop ends the run at once and Claude Code with it (it takes seconds to wind
      // down); what it had running in the background ends too.
      this.close(live);
      return { state, status: "cancelled" };
    }
    if (turn.failure) {
      throw new Error(turn.failure);
    }
    return { state, status: "completed" };
  }

  /** What a Claude Code process is started with; a thread that changes any of it needs a new one. */
  private async sessionKey(context: RunContext): Promise<string> {
    const { thread, project } = context;
    return JSON.stringify([
      project.path,
      project.extraPaths ?? [],
      thread.model,
      thread.effort ?? null,
      thread.approval,
      await this.harness(),
      await this.findExecutable(),
      await this.allowTelemetry(),
      await this.userEnv(),
    ]);
  }

  private async open(context: RunContext, key: string): Promise<LiveSession> {
    const query = await this.loadQuery();
    const { thread, project } = context;
    const permissionMode = PERMISSION_MODES[thread.approval];
    const pathToClaudeCodeExecutable = await this.executable();
    const session = new LiveSession(thread.id, key, context.state.claudeSessionId);
    const flixa = (await this.harness()) === "flixa";
    /** The run a tool call of the session belongs to. */
    const currentTurn = async () => session.turn ?? (await this.waitForTurn(session));
    session.query = query({
      prompt: session.input,
      options: {
        cwd: project.path,
        additionalDirectories: project.extraPaths,
        resume: session.sessionId,
        model: thread.model === "default" ? undefined : thread.model,
        ...(isEffort(thread.effort) ? { effort: thread.effort } : {}),
        includePartialMessages: true,
        abortController: session.abortController,
        pathToClaudeCodeExecutable,
        ...(flixa
          ? {
              // Flixa's tools, instructions and approval rules; Claude Code's sign-in,
              // models and loop. Its own tools are off, and so is every MCP server but
              // this one. The user's settings stay (their model and effort), the
              // project's do not: Flixa's instructions read AGENTS.md themselves.
              tools: [],
              mcpServers: {
                [FLIXA_MCP_SERVER]: createFlixaToolServer({
                  tools: CORE_TOOLS,
                  host: createNodeToolHost({
                    workspaceRoot: project.path,
                    additionalRoots: project.extraPaths,
                    // Claude Code's own background tasks are off with its tools.
                    background: false,
                  }),
                  mode: FLIXA_APPROVAL_MODES[thread.approval],
                  turn: async () => {
                    const turn = await currentTurn();
                    return turn
                      ? {
                          signal: turn.context.signal,
                          emit: (event) => turn.context.emit(event),
                          requestApproval: (callId, note, key) =>
                            turn.context.requestApproval(callId, note, key),
                          denied: (callId) => turn.deniedCalls.add(callId),
                        }
                      : null;
                  },
                }),
              },
              strictMcpConfig: true,
              settingSources: ["user"] as SettingSource[],
              systemPrompt: await buildAgentInstructions(project.path, project.extraPaths),
              // Every call reaches Flixa's rules, which decide in the tool server.
              permissionMode: "default" as const,
            }
          : {
              permissionMode,
              allowDangerouslySkipPermissions: permissionMode === "bypassPermissions",
              settingSources: ["user", "project", "local"] as SettingSource[],
              systemPrompt: { type: "preset" as const, preset: "claude_code" as const },
              // Questions need their own UI; until then Claude asks in plain text.
              disallowedTools: ["AskUserQuestion"],
            }),
        // Claude Code repeats each message when it takes it: how a steer is known to have arrived.
        extraArgs: { "replay-user-messages": null },
        env: await this.processEnv(),
        stderr: (data) => {
          session.stderr.push(data);
          if (session.stderr.length > 50) {
            session.stderr.shift();
          }
        },
        canUseTool: async (toolName, input, options) => {
          // Flixa's rules decide where its tools run (`callFlixaTool`), and ask there.
          if (flixa && toolName.startsWith(FLIXA_TOOL_PREFIX)) {
            return { behavior: "allow", updatedInput: input };
          }
          // A turn Claude Code began itself may ask before its run is shown.
          const turn = await currentTurn();
          if (!turn) {
            return { behavior: "deny", message: "The session was closed." };
          }
          const full = toolInputText(toolName, input);
          turn.context.emit({
            type: "tool_started",
            callId: options.toolUseID,
            name: toolName,
            title: describeClaudeTool(toolName, input),
            ...(full === undefined ? {} : { input: full }),
          });
          const note =
            options.title ?? options.decisionReason ?? `${toolName} needs your approval.`;
          const approved = await turn.context.requestApproval(
            options.toolUseID,
            note,
            approvalKey(toolName, input),
          );
          if (!approved) {
            turn.deniedCalls.add(options.toolUseID);
          }
          return approved
            ? { behavior: "allow", updatedInput: input }
            : { behavior: "deny", message: "The user denied this tool call." };
        },
      },
    });
    this.sessions.set(thread.id, session);
    void this.read(session);
    return session;
  }

  /** Read everything a Claude Code process sends, for as long as it lives. */
  private async read(session: LiveSession): Promise<void> {
    let failure: unknown;
    try {
      for await (const message of session.query) {
        if (session.closed) {
          break;
        }
        if ("session_id" in message && typeof message.session_id === "string") {
          session.sessionId = message.session_id;
        }
        this.noteRateLimits(message);
        if (session.tasks.apply(message)) {
          this.host?.backgroundTasksChanged(session.threadId, session.tasks.list());
          this.closeWhenIdle(session);
        }
        // Claude Code has taken a message: a steer shows in the transcript from here.
        if (message.type === "user" && "isReplay" in message && message.isReplay) {
          const steerId = session.steers.get(message.uuid);
          if (steerId) {
            session.steers.delete(message.uuid);
            session.turn?.context.steered(steerId);
          }
          continue;
        }
        // A background task ended and Claude Code goes on by itself: ask for a run to show it.
        if (!session.turn && beginsTurn(message)) {
          await this.waitForTurn(session);
          if (session.closed) {
            break;
          }
        }
        const turn = session.turn;
        if (!turn) {
          continue;
        }
        // With no effort of ours, the session reports the one Claude Code chose itself.
        const { thread } = turn.context;
        if (
          message.type === "system" &&
          message.subtype === "init" &&
          !isEffort(thread.effort) &&
          isEffort(message.effort ?? undefined)
        ) {
          this.observedEffort.set(thread.model, message.effort as Effort);
        }
        const handled = handleMessage(message, turn.context, turn.seen, turn.currentMessageId);
        turn.currentMessageId = handled.currentMessageId;
        if (handled.failure) {
          turn.failure = handled.failure;
        }
        if (message.type !== "result") {
          continue;
        }
        await Promise.all([
          this.reportContext(session, turn),
          // The turn does not wait long for it: a late answer shows with the next read.
          Promise.race([this.readPlanUsage(), delay(PLAN_USAGE_WAIT_MS)]),
        ]);
        // A steer that came too late for this turn runs as a turn of its own, right after.
        if (session.steers.size > 0) {
          continue;
        }
        if (session.tasks.list().length === 0) {
          // Nothing keeps the process: it ends, and the run with it.
          session.finishing = true;
          session.input.close();
          continue;
        }
        session.turn = null;
        turn.end();
      }
    } catch (error) {
      failure = error;
    }
    this.close(session, failure);
  }

  /**
   * Ask Claude Code what its context holds, as a turn ends and its process still answers:
   * the exact size, and what it is made of. It is counted locally, with no request.
   */
  private async reportContext(session: LiveSession, turn: Turn): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    try {
      const usage = await Promise.race([
        session.query.getContextUsage({ detail: "summary" }),
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), CONTEXT_USAGE_TIMEOUT_MS);
        }),
      ]);
      const parts = claudeContextParts(usage);
      if (usage && parts.length > 0) {
        turn.context.emit({
          type: "usage",
          contextTokens: usage.totalTokens,
          ...(usage.rawMaxTokens > 0 ? { contextWindow: usage.rawMaxTokens } : {}),
          contextParts: parts,
        });
      }
    } catch {
      // The size from the turn's requests stands; only the breakdown is missing.
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Ask Claude Code for the plan's usage: the data behind its `/usage`, which has what
   * the rate limit events leave out, the weekly limit of a model with one of its own
   * (Fable). Claude Code reads it from Anthropic with its own sign-in. A process of its
   * own answers, one that gets no prompt (no tokens are spent) and has the environment
   * the read needs (`claudeUsageEnv`): a thread's process does not ask Anthropic. One
   * read at a time. The call is experimental in the SDK: without an answer, what the
   * events said stands.
   */
  private readPlanUsage(): Promise<void> {
    this.usageRead ??= (async () => {
      let timer: NodeJS.Timeout | undefined;
      try {
        const query = await this.loadQuery();
        const session = query({
          prompt: noPrompt(),
          options: {
            pathToClaudeCodeExecutable: await this.executable(),
            settingSources: ["user"],
            env: claudeUsageEnv(await this.allowTelemetry(), await this.baseEnv()),
          },
        });
        try {
          const usage = await Promise.race([
            session.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({
              // Only the limits: the rest is a scan of a week of transcripts.
              skipBehaviors: true,
            }),
            new Promise<null>((resolve) => {
              timer = setTimeout(() => resolve(null), PLAN_USAGE_TIMEOUT_MS);
            }),
          ]);
          this.rateLimits = mergeUsage(this.rateLimits, claudePlanUsage(usage));
        } finally {
          session.close();
        }
      } catch {
        // Not installed, an older Claude Code, or no answer from Anthropic.
      } finally {
        clearTimeout(timer);
        this.usageRead = null;
      }
    })();
    return this.usageRead;
  }

  /** The run that shows what Claude Code does now; null when the session closes first. */
  private waitForTurn(session: LiveSession): Promise<Turn | null> {
    if (session.turn || session.closed) {
      return Promise.resolve(session.turn);
    }
    const waiting = new Promise<Turn | null>((resolve) => {
      session.waiters.push(() => resolve(session.turn));
    });
    this.host?.wake(session.threadId);
    return waiting;
  }

  /**
   * A process kept for its background tasks has none left. When one ended by itself, Claude
   * Code begins a turn about it at once; when nothing follows (the user stopped the task),
   * the process is not needed.
   */
  private closeWhenIdle(session: LiveSession): void {
    clearTimeout(session.idleTimer);
    if (session.tasks.list().length > 0) {
      return;
    }
    session.idleTimer = setTimeout(() => {
      if (!session.turn && session.waiters.length === 0 && session.tasks.list().length === 0) {
        this.close(session);
      }
    }, IDLE_SESSION_MS);
    session.idleTimer.unref();
  }

  /** End a Claude Code process and what it has running. `failure`: why it ended by itself. */
  private close(session: LiveSession, failure?: unknown): void {
    if (session.closed) {
      return;
    }
    session.closed = true;
    clearTimeout(session.idleTimer);
    if (this.sessions.get(session.threadId) === session) {
      this.sessions.delete(session.threadId);
    }
    session.input.close();
    session.abortController.abort();
    try {
      session.query.close();
    } catch {
      // Already gone.
    }
    if (session.tasks.clear()) {
      this.host?.backgroundTasksChanged(session.threadId, []);
    }
    const turn = session.turn;
    session.turn = null;
    session.releaseWaiters();
    turn?.end(failure);
  }

  /**
   * Claude Code reads the message after the tool call it is in. One that comes as the
   * turn ends is answered in a turn of its own, which the same run shows.
   */
  async steer(threadId: string, message: SteerMessage): Promise<void> {
    const session = this.sessions.get(threadId);
    if (!session?.turn || session.closed || session.finishing) {
      throw new Error("Claude Code has no turn in progress.");
    }
    const uuid = randomUUID();
    session.steers.set(uuid, message.id);
    session.input.push(userMessage(message.text, message.images, { uuid, priority: "next" }));
  }

  async stopBackgroundTask(threadId: string, taskId: string): Promise<void> {
    await this.sessions.get(threadId)?.query.stopTask(taskId);
  }

  forgetThread(threadId: string): void {
    const session = this.sessions.get(threadId);
    if (session) {
      this.close(session);
    }
  }

  dispose(): void {
    for (const session of this.sessions.values()) {
      this.close(session);
    }
  }
}

/** How long a turn's end waits for Claude Code's count of its context. */
const CONTEXT_USAGE_TIMEOUT_MS = 2_000;
/** How long a turn's end waits for the plan's usage, which Claude Code asks Anthropic for. */
const PLAN_USAGE_TIMEOUT_MS = 15_000;

/** How long the end of a turn waits for that read. */
const PLAN_USAGE_WAIT_MS = 3_000;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms).unref();
  });
}

/** How long a process with no turn and no background task left is kept. */
const IDLE_SESSION_MS = 60_000;

/** The run a session's messages go to. */
interface Turn {
  context: RunContext;
  seen: SeenMessages;
  deniedCalls: Set<string>;
  currentMessageId: string | null;
  failure: string | null;
  /** Settle the run: with an error when Claude Code ended by itself with one. */
  end(error?: unknown): void;
}

/** A Claude Code process and what this app keeps about it. */
class LiveSession {
  query!: Query;
  readonly input = new MessageStream();
  readonly abortController = new AbortController();
  turn: Turn | null = null;
  /** Asked to end after its turn's result; its run ends when the process has. */
  finishing = false;
  idleTimer: NodeJS.Timeout | undefined;
  closed = false;
  /** Called when a run takes the session, or it closes. */
  readonly waiters: Array<() => void> = [];
  /** Steers sent, by message uuid -> queued message id, until Claude Code has taken them. */
  readonly steers = new Map<string, string>();
  readonly tasks = new BackgroundTaskList();
  readonly stderr: string[] = [];

  constructor(
    readonly threadId: string,
    readonly key: string,
    public sessionId: string | undefined,
  ) {}

  releaseWaiters(): void {
    for (const waiter of this.waiters.splice(0)) {
      waiter();
    }
  }
}

/** The messages for a Claude Code process: it waits for the next one until `close`. */
class MessageStream implements AsyncIterable<SDKUserMessage> {
  private readonly waiting: SDKUserMessage[] = [];
  private notify: (() => void) | null = null;
  private closed = false;

  push(message: SDKUserMessage): void {
    this.waiting.push(message);
    this.notify?.();
  }

  close(): void {
    this.closed = true;
    this.notify?.();
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<SDKUserMessage> {
    for (;;) {
      const next = this.waiting.shift();
      if (next) {
        yield next;
        continue;
      }
      if (this.closed) {
        return;
      }
      await new Promise<void>((resolve) => {
        this.notify = resolve;
      });
      this.notify = null;
    }
  }
}

/** Whether Claude Code's own conversation goes on with this message (not a subagent's). */
function beginsTurn(message: SDKMessage): boolean {
  if (message.type === "system") {
    return message.subtype === "init";
  }
  return (
    (message.type === "stream_event" || message.type === "assistant") && !message.parent_tool_use_id
  );
}

/**
 * What Claude Code has running in the background, from its `task_*` messages. Its
 * `background_tasks_changed` message lists them all and is what counts once one has come;
 * a Claude Code that does not send it is followed by each task's start and end instead.
 */
export class BackgroundTaskList {
  private live = new Map<string, BackgroundTask>();
  /** Every task seen starting, in the foreground too: one may move to the background. */
  private readonly started = new Map<string, { kind: BackgroundTask["kind"]; title: string }>();
  private listed = false;

  constructor(private readonly now: () => number = Date.now) {}

  list(): BackgroundTask[] {
    return [...this.live.values()];
  }

  /** Forget every task. True when there were any. */
  clear(): boolean {
    const had = this.live.size > 0;
    this.live = new Map();
    return had;
  }

  /** Follow one message from Claude Code. True when the list changed. */
  apply(message: SDKMessage): boolean {
    if (message.type !== "system") {
      return false;
    }
    switch (message.subtype) {
      case "background_tasks_changed": {
        this.listed = true;
        const next = new Map<string, BackgroundTask>();
        for (const task of message.tasks) {
          // Housekeeping of Claude Code's own is not the agent's work.
          if (task.ambient) {
            continue;
          }
          next.set(
            task.task_id,
            this.live.get(task.task_id) ??
              this.task(task.task_id, taskKind(task.task_type), task.description),
          );
        }
        this.live = next;
        return true;
      }
      case "task_started": {
        const known = { kind: taskKind(message.task_type), title: message.description };
        this.started.set(message.task_id, known);
        if (this.listed || !message.is_backgrounded || message.ambient) {
          return false;
        }
        this.live.set(message.task_id, this.task(message.task_id, known.kind, known.title));
        return true;
      }
      case "task_updated": {
        const { status, is_backgrounded: backgrounded } = message.patch;
        if (status === "completed" || status === "failed" || status === "killed") {
          return this.live.delete(message.task_id);
        }
        const known = this.started.get(message.task_id);
        if (!this.listed && backgrounded && known && !this.live.has(message.task_id)) {
          this.live.set(message.task_id, this.task(message.task_id, known.kind, known.title));
          return true;
        }
        return false;
      }
      case "task_progress": {
        const task = this.live.get(message.task_id);
        const detail = message.summary ?? message.last_tool_name;
        if (!task || !detail || task.detail === detail) {
          return false;
        }
        this.live.set(message.task_id, { ...task, detail });
        return true;
      }
      case "task_notification":
        this.started.delete(message.task_id);
        return this.live.delete(message.task_id);
      default:
        return false;
    }
  }

  private task(id: string, kind: BackgroundTask["kind"], title: string): BackgroundTask {
    return { id, kind, title: title || this.started.get(id)?.title || id, startedAt: this.now() };
  }
}

function taskKind(type: string | undefined): BackgroundTask["kind"] {
  if (type === "local_bash") {
    return "shell";
  }
  return type === "local_agent" ? "agent" : "other";
}

interface HandledMessage {
  currentMessageId: string | null;
  failure?: string;
}

/** Tool calls the model is writing, by content block index: the input so far and its title. */
type WritingCalls = Map<number, { id: string; name: string; json: string; title: string }>;

/** How much of a call's input is read for its title while it is being written. */
const WRITING_TITLE_LIMIT = 2_000;

export interface SeenMessages {
  streamed: Set<string>;
  deniedCalls: ReadonlySet<string>;
  writing: WritingCalls;
  /** The message each subagent is writing, by its Agent call's ID. */
  subagentMessages: Map<string, string>;
  /** The model request in progress: its model and what its prompt takes, cache included. */
  request?: { model: string; promptTokens: number };
  /** Compactions of the turn so far, and whether the last one is still under way. */
  compaction?: {
    count: number;
    running: boolean;
    /** The last one was said to have ended, with no boundary yet: one may still follow. */
    ended?: boolean;
  };
}

/** The tokens of a request's prompt: what was read from and written to the cache counts too. */
function promptTokens(
  usage:
    | {
        input_tokens?: number | null;
        cache_creation_input_tokens?: number | null;
        cache_read_input_tokens?: number | null;
      }
    | null
    | undefined,
): number | undefined {
  if (typeof usage?.input_tokens !== "number") {
    return undefined;
  }
  return (
    usage.input_tokens +
    (usage.cache_creation_input_tokens ?? 0) +
    (usage.cache_read_input_tokens ?? 0)
  );
}

/**
 * The context window of the model that answered, from a result's per-model usage. Subagents
 * may run on other models, so a list of several is only read by the model's name.
 */
function contextWindowOf(
  modelUsage: Record<string, { contextWindow?: number }> | undefined,
  model: string | undefined,
): number | undefined {
  const entries = Object.entries(modelUsage ?? {});
  const entry =
    entries.find(([name]) => name === model) ??
    entries.find(([name]) => model !== undefined && name.startsWith(model)) ??
    (entries.length === 1 ? entries[0] : undefined);
  const size = entry?.[1].contextWindow;
  return typeof size === "number" && size > 0 ? size : undefined;
}

export function handleMessage(
  message: SDKMessage,
  context: RunContext,
  seen: SeenMessages,
  currentMessageId: string | null,
): HandledMessage {
  const { streamed, deniedCalls, writing, subagentMessages } = seen;
  switch (message.type) {
    case "stream_event": {
      const event = message.event;
      // What a subagent writes goes into its Agent call, as it writes it. Its tool calls
      // come whole, with its messages.
      if (message.parent_tool_use_id) {
        const parentCallId = message.parent_tool_use_id;
        if (event.type === "message_start") {
          subagentMessages.set(parentCallId, event.message.id);
        } else if (event.type === "content_block_delta") {
          if (event.delta.type === "text_delta" && event.delta.text) {
            context.emit({ type: "text_delta", delta: event.delta.text, parentCallId });
          } else if (event.delta.type === "thinking_delta" && event.delta.thinking) {
            context.emit({ type: "reasoning_delta", delta: event.delta.thinking, parentCallId });
          } else {
            return { currentMessageId };
          }
          const writingId = subagentMessages.get(parentCallId);
          if (writingId) {
            streamed.add(writingId);
          }
        }
        return { currentMessageId };
      }
      if (event.type === "message_start") {
        writing.clear();
        const prompt = promptTokens(event.message.usage);
        if (prompt !== undefined) {
          seen.request = { model: event.message.model, promptTokens: prompt };
          context.emit({ type: "usage", contextTokens: prompt });
        }
        return { currentMessageId: event.message.id };
      }
      // The reply is done: it is part of the context from here on.
      if (event.type === "message_delta") {
        const prompt = promptTokens(event.usage) ?? seen.request?.promptTokens;
        if (prompt !== undefined) {
          context.emit({
            type: "usage",
            contextTokens: prompt + (event.usage?.output_tokens ?? 0),
          });
        }
        return { currentMessageId };
      }
      // The model has begun to write a tool call; its input follows piece by piece.
      if (event.type === "content_block_start" && event.content_block.type === "tool_use") {
        const { id } = event.content_block;
        const name = flixaToolName(event.content_block.name);
        writing.set(event.index, { id, name, json: "", title: name });
        context.emit({ type: "tool_started", callId: id, name, title: name, writing: true });
        return { currentMessageId };
      }
      // A long edit is written for a while: name its file as soon as the path has arrived.
      if (event.type === "content_block_delta" && event.delta.type === "input_json_delta") {
        const call = writing.get(event.index);
        if (call && call.json.length <= WRITING_TITLE_LIMIT) {
          call.json += event.delta.partial_json;
          const title = describeClaudeTool(call.name, completeStringArguments(call.json));
          if (title !== call.title) {
            call.title = title;
            context.emit({
              type: "tool_started",
              callId: call.id,
              name: call.name,
              title,
              writing: true,
            });
          }
        }
        return { currentMessageId };
      }
      if (event.type === "content_block_delta") {
        // Thinking Claude Code does not show comes as empty deltas (only a signature follows).
        if (event.delta.type === "text_delta" && event.delta.text) {
          context.emit({ type: "text_delta", delta: event.delta.text });
        } else if (event.delta.type === "thinking_delta" && event.delta.thinking) {
          context.emit({ type: "reasoning_delta", delta: event.delta.thinking });
        } else {
          return { currentMessageId };
        }
        if (currentMessageId) {
          streamed.add(currentMessageId);
        }
      }
      return { currentMessageId };
    }
    case "assistant": {
      // A subagent's conversation shows inside its Agent call: what it writes and the
      // tool calls it makes.
      const parentCallId = message.parent_tool_use_id ?? undefined;
      const inSubagent = parentCallId ? { parentCallId } : {};
      const alreadyStreamed = streamed.has(message.message.id);
      for (const block of message.message.content) {
        if (block.type === "text" && !alreadyStreamed) {
          if (block.text) {
            context.emit({ type: "text_delta", delta: block.text, ...inSubagent });
          }
        } else if (block.type === "thinking" && !alreadyStreamed) {
          if (block.thinking) {
            context.emit({ type: "reasoning_delta", delta: block.thinking, ...inSubagent });
          }
        } else if (block.type === "tool_use") {
          const input = isRecord(block.input) ? block.input : {};
          const name = flixaToolName(block.name);
          const full = toolInputText(name, input);
          context.emit({
            type: "tool_started",
            callId: block.id,
            name,
            title: describeClaudeTool(name, input),
            ...(full === undefined ? {} : { input: full }),
            ...inSubagent,
          });
        }
      }
      if (parentCallId) {
        return { currentMessageId };
      }
      if (message.error) {
        return { currentMessageId, failure: `Claude Code error: ${message.error}` };
      }
      return { currentMessageId };
    }
    case "user": {
      // A subagent's tool results end its own calls (found by their IDs, inside its Agent
      // call); the task it was given is that call's input.
      const content = message.message.content;
      if (!Array.isArray(content)) {
        return { currentMessageId };
      }
      for (const block of content) {
        if (block.type === "tool_result") {
          subagentMessages.delete(block.tool_use_id);
          const denied = deniedCalls.has(block.tool_use_id);
          context.emit({
            type: "tool_finished",
            callId: block.tool_use_id,
            status: denied ? "denied" : block.is_error ? "failed" : "done",
            output: toolResultText(block.content),
          });
        }
      }
      return { currentMessageId };
    }
    case "result": {
      const usage = message.usage as { input_tokens?: number; output_tokens?: number };
      context.emit({
        type: "usage",
        inputTokens: usage.input_tokens,
        outputTokens: usage.output_tokens,
        costUsd: message.total_cost_usd,
        contextWindow: contextWindowOf(message.modelUsage, seen.request?.model),
      });
      if (message.subtype !== "success") {
        const errors = "errors" in message && Array.isArray(message.errors) ? message.errors : [];
        return {
          currentMessageId,
          failure:
            errors.length > 0 ? errors.join("\n") : `Claude Code stopped: ${message.subtype}`,
        };
      }
      return { currentMessageId };
    }
    case "system": {
      const compaction = (seen.compaction ??= { count: 0, running: false });
      const id = () => `compaction-${compaction.count}`;
      if (message.subtype === "status") {
        if (message.status === "compacting") {
          if (!compaction.running) {
            compaction.count += 1;
            compaction.running = true;
            compaction.ended = false;
            context.emit({ type: "compaction", id: id(), status: "running" });
          }
        } else if (compaction.running && message.compact_result) {
          // How it ended, when no boundary said so. After `/compact` the boundary comes
          // next, and adds its numbers to the same compaction.
          compaction.running = false;
          compaction.ended = true;
          context.emit({
            type: "compaction",
            id: id(),
            status: message.compact_result === "success" ? "done" : "failed",
            note: message.compact_error,
          });
        }
        return { currentMessageId };
      }
      // Claude Code summarized the conversation: the context is smaller from here.
      if (message.subtype === "compact_boundary") {
        if (!compaction.running && !compaction.ended) {
          compaction.count += 1;
        }
        compaction.running = false;
        compaction.ended = false;
        const { pre_tokens: before, post_tokens: after } = message.compact_metadata ?? {};
        context.emit({
          type: "compaction",
          id: id(),
          status: "done",
          tokensBefore: typeof before === "number" ? before : undefined,
          tokensAfter: typeof after === "number" ? after : undefined,
        });
        if (typeof after === "number") {
          context.emit({ type: "usage", contextTokens: after });
        }
      }
      return { currentMessageId };
    }
    default:
      return { currentMessageId };
  }
}

function toolResultText(content: unknown): string {
  if (typeof content === "string") {
    return content;
  }
  if (Array.isArray(content)) {
    return content
      .map((part) =>
        isRecord(part) && part["type"] === "text" && typeof part["text"] === "string"
          ? part["text"]
          : "",
      )
      .filter(Boolean)
      .join("\n");
  }
  return "";
}

/** A prompt stream that never sends anything: the session starts and waits. */
function noPrompt(): AsyncIterable<SDKUserMessage> {
  return {
    [Symbol.asyncIterator]: () => ({
      next: () => new Promise<IteratorResult<SDKUserMessage>>(() => undefined),
    }),
  };
}

/** A message as Claude Code takes it from the stream; images go as blocks beside the text. */
function userMessage(
  text: string,
  images: readonly RunImage[],
  extra: Pick<SDKUserMessage, "uuid" | "priority"> = {},
): SDKUserMessage {
  return {
    type: "user",
    parent_tool_use_id: null,
    message: {
      role: "user",
      content:
        images.length === 0
          ? text
          : [
              ...(text ? [{ type: "text" as const, text }] : []),
              ...images.map((image) => ({
                type: "image" as const,
                source: {
                  type: "base64" as const,
                  media_type: image.mediaType as
                    | "image/png"
                    | "image/jpeg"
                    | "image/gif"
                    | "image/webp",
                  data: image.base64,
                },
              })),
            ],
    },
    ...extra,
  };
}

/** A one-line title for a Claude Code tool call, e.g. `Edit src/a.ts` or `Bash: pnpm test`. */
export function describeClaudeTool(name: string, input: Record<string, unknown>): string {
  const text = (key: string) => (typeof input[key] === "string" ? (input[key] as string) : "");
  const target =
    text("file_path") ||
    text("notebook_path") ||
    text("path") ||
    text("pattern") ||
    text("url") ||
    text("query") ||
    text("description");
  if (name === "Bash") {
    const command = text("command").split(/\r?\n/)[0] ?? "";
    return `Bash: ${command.length > 80 ? `${command.slice(0, 77)}…` : command}`;
  }
  return target ? `${name} ${target}` : name;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
