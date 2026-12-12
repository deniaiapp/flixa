import { tm } from "../messages";
import { approvalKey } from "./approval-key";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname } from "node:path";
import { Readable, Writable } from "node:stream";
import * as acp from "@agentclientprotocol/sdk";
import { resolveGuardedPath } from "@deniai/flixa-core/node";
import {
  projectFolders,
  type AcpAgentConfig,
  type ApprovalLevel,
  type ModelOption,
  type ProviderId,
  type ProviderStatus,
  type Thread,
} from "../../shared/types";
import { AGENT_PRIVACY_ENV, findOnPath, mergeEnv, resolveCli, type Launch } from "../executables";
import {
  errorMessage,
  NO_ENV,
  type EnvSource,
  type Provider,
  type RunContext,
  type RunOutcome,
} from "./types";

type ToolKind = NonNullable<acp.ToolCall["kind"]>;

/** Tool kinds that run without asking at each approval level (others ask). */
const AUTO_ALLOWED: Readonly<Record<ApprovalLevel, ReadonlySet<ToolKind> | "all">> = {
  manual: new Set<ToolKind>(),
  safe: new Set<ToolKind>(["read", "search", "think", "edit", "move", "switch_mode"]),
  auto: new Set<ToolKind>(["read", "search", "think", "edit", "move", "switch_mode"]),
  full: "all",
};

/** The model of a thread that leaves the choice to the agent. */
export const AGENT_DEFAULT_MODEL = "default";

/** How long an agent may take to answer when it is only asked what it offers. */
const PROBE_TIMEOUT_MS = 20_000;
/** How long a failed or signed-out answer is believed before the agent is asked again. */
const PROBE_RETRY_MS = 5_000;
/** How long the user may take in the agent's sign-in (a page in the browser). */
const SIGN_IN_TIMEOUT_MS = 5 * 60_000;

/** The JSON-RPC error code of an agent that wants a sign-in first. */
const AUTH_REQUIRED = -32000;

function isAuthRequired(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: unknown }).code === AUTH_REQUIRED
  );
}

/** What an ACP provider is made from: a program that speaks the protocol over stdio. */
export interface AcpAgentSpec {
  id: ProviderId;
  label: string;
  /** How the agent is started; null when its program is not found. */
  launch(): Promise<Launch | null>;
  /** The status line of an agent that was found. */
  found(launch: Launch): string;
  /** The status line of an agent that was not found. */
  notFound(): string;
  /**
   * Start the agent once, outside of any thread, to learn its models and whether it is
   * signed in. Without it the models are known from the first thread on.
   */
  probe?: boolean;
  /** The sign-in method `signIn` uses when the agent offers it; otherwise its first one. */
  authMethod?: string;
  /** What to do about a missing sign-in, said after "<name> is not signed in." */
  signInHint?: string;
  /** The models or the sign-in changed: lists and statuses read before are stale. */
  onChanged?: () => void;
}

/**
 * How a command is started: a path as it is, a bare name such as `gemini` from PATH
 * (handling npm's `.cmd` shims on Windows).
 */
export function launchCommand(
  command: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): Launch | null {
  const name = command.trim();
  if (!name) {
    return null;
  }
  if (/[\\/]/.test(name)) {
    const resolved = resolveCli({ configured: name, name });
    return resolved ? { ...resolved, args: [...resolved.args, ...args] } : null;
  }
  const launch = resolveCli({ configured: "", name, env });
  if (launch) {
    return { ...launch, args: [...launch.args, ...args] };
  }
  const shim = process.platform === "win32" ? findOnPath([`${name}.cmd`], env) : null;
  return shim ? { command: "cmd.exe", args: ["/d", "/s", "/c", shim, ...args] } : null;
}

/** An agent the user added in Settings: its command, looked up on the PATH they set for it. */
export function configuredAgent(config: AcpAgentConfig, userEnv: EnvSource = NO_ENV): AcpAgentSpec {
  const shown = [config.command, ...config.args].join(" ");
  return {
    id: `acp:${config.id}`,
    label: config.name,
    launch: async () =>
      launchCommand(config.command, config.args, mergeEnv(process.env, [await userEnv()])),
    found: () => tm("commandIs", { command: shown }),
    notFound: () => tm("commandNotFound", { command: config.command }),
  };
}

type SelectOption = Extract<acp.SessionConfigOption, { type: "select" }>;

/** A selector's values, those of its groups in one list. */
function selectValues(option: SelectOption): acp.SessionConfigSelectOption[] {
  return option.options.flatMap((entry) => ("options" in entry ? entry.options : [entry]));
}

/**
 * The agent's selector of a kind. Agents mark theirs with a category; one that gives none
 * is found by its id.
 */
export function findSelect(
  options: readonly acp.SessionConfigOption[],
  category: "model" | "thought_level",
): SelectOption | undefined {
  const selects = options.filter((option): option is SelectOption => option.type === "select");
  const byId = category === "model" ? /^models?$/i : /thought|thinking|reasoning|effort/i;
  return (
    selects.find((option) => option.category === category) ??
    selects.find((option) => !option.category && byId.test(option.id))
  );
}

/** The thinking levels an agent listed while a model was selected. */
export interface ThinkingLevels {
  efforts: string[];
  labels: Record<string, string>;
  /** The level a new session starts with; unknown when only changed sessions were seen. */
  initial?: string;
}

/**
 * Keeps the thinking levels of the model `options` has selected: an agent lists only those
 * of the current model. `fresh` says the options are a new session's own, so the selected
 * level is the one the agent starts that model with.
 */
export function rememberLevels(
  known: Map<string, ThinkingLevels>,
  options: readonly acp.SessionConfigOption[],
  fresh: boolean,
): void {
  const select = findSelect(options, "thought_level");
  const values = select ? selectValues(select) : [];
  if (!select || values.length === 0) {
    return;
  }
  const model = findSelect(options, "model")?.currentValue ?? AGENT_DEFAULT_MODEL;
  const initial = fresh ? select.currentValue : known.get(model)?.initial;
  known.set(model, {
    efforts: values.map((value) => value.value),
    labels: Object.fromEntries(values.map((value) => [value.value, value.name])),
    ...(initial === undefined ? {} : { initial }),
  });
}

/**
 * The model menu of an agent, from a session's options and the thinking levels seen so far
 * (`rememberLevels`). A model never seen selected is taken to have the levels of the one
 * that is. Empty when the agent offers neither models nor levels.
 */
export function modelsFromConfig(
  options: readonly acp.SessionConfigOption[],
  known: ReadonlyMap<string, ThinkingLevels>,
): ModelOption[] {
  const select = findSelect(options, "model");
  const current = known.get(select?.currentValue ?? AGENT_DEFAULT_MODEL);
  const withLevels = (model: ModelOption): ModelOption => {
    const own = known.get(model.id);
    const levels = own ?? current;
    if (!levels) {
      return model;
    }
    return {
      ...model,
      efforts: levels.efforts,
      effortLabels: levels.labels,
      ...(own?.initial === undefined ? {} : { defaultEffort: own.initial }),
    };
  };
  if (!select) {
    return current ? [withLevels({ id: AGENT_DEFAULT_MODEL, label: "Agent default" })] : [];
  }
  return selectValues(select).map((value) =>
    withLevels({
      id: value.value,
      label: value.name,
      ...(value.description ? { description: value.description } : {}),
    }),
  );
}

/** A started agent that has answered `initialize`. */
interface AgentProcess {
  child: ChildProcessWithoutNullStreams;
  connection: acp.ClientConnection;
  init: acp.InitializeResponse;
  /** The last of what the agent wrote to stderr. */
  stderr: string[];
}

interface LiveSession extends AgentProcess {
  sessionId: string;
  cwd: string;
  /** The folders the agent's file requests may touch: `cwd` and the project's other folders. */
  roots: string[];
  /** The project's other folders as the agent was told of them; null when it takes none. */
  sentDirs: string[] | null;
  /** The turn currently streaming into this session. */
  context: RunContext | null;
  /** The agent said it takes image content blocks. */
  acceptsImages: boolean;
  /** The session's options (model, thinking level, …) with their current values. */
  configOptions: acp.SessionConfigOption[];
  /** The summary of each compaction so far, by its id: it arrives in pieces. */
  summaries: Map<string, string>;
}

/** What an agent said when it was asked outside of a thread. */
interface Probe {
  signedIn: boolean;
  /** It did not answer: nothing was learned, and it is asked again soon. */
  failed?: boolean;
}

type ClientApp = ReturnType<typeof acp.client>;

/** How a compaction's state in the protocol shows in the transcript. */
function compactionStatus(status: acp.CompactionStatus): "running" | "done" | "failed" {
  if (status === "in_progress") {
    return "running";
  }
  return status === "completed" ? "done" : "failed";
}

function textOf(content: acp.ContentBlock | undefined): string {
  return content?.type === "text" ? content.text : "";
}

/**
 * The command of a call that runs one, where the agent gives it as `command` in the
 * call's raw input (a string, or the program and its arguments). Agents need not.
 */
export function acpCommand(kind: string | null | undefined, rawInput: unknown): string | undefined {
  if (kind !== "execute" || typeof rawInput !== "object" || rawInput === null) {
    return undefined;
  }
  const command = (rawInput as Record<string, unknown>)["command"];
  const text =
    typeof command === "string"
      ? command
      : Array.isArray(command) && command.every((word) => typeof word === "string")
        ? command.join(" ")
        : "";
  return text.trim() ? text : undefined;
}

/** `input` of a `tool_started` event, when the call has a command to show. */
function commandInput(kind: string | null | undefined, rawInput: unknown): { input?: string } {
  const command = acpCommand(kind, rawInput);
  return command === undefined ? {} : { input: command };
}

function toolContentText(content: acp.ToolCallContent[] | null | undefined): string | undefined {
  if (!content || content.length === 0) {
    return undefined;
  }
  return content
    .map((entry) => {
      if (entry.type === "content") return textOf(entry.content);
      if (entry.type === "diff") return `--- ${entry.path}\n${entry.newText}`;
      return "";
    })
    .filter(Boolean)
    .join("\n");
}

function stderrTail(stderr: readonly string[]): string {
  return stderr.join("").trim().split(/\r?\n/).slice(-5).join("\n");
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

/**
 * Any agent that speaks the Agent Client Protocol over stdio: the ones the user adds (for
 * example Gemini CLI with its ACP flag) and Antigravity (`antigravity.ts`). The agent runs
 * its own tools and sign-in; this app shows the transcript, answers permission requests,
 * serves file reads and writes inside the project, and sets the model and thinking level
 * the thread chose among the agent's session options.
 */
export class AcpProvider implements Provider {
  readonly kind = "agent" as const;
  readonly id: ProviderId;
  label: string;
  /** Live agent processes, one per app thread. */
  private readonly sessions = new Map<string, LiveSession>();
  /** The thinking levels seen for each model. */
  private readonly levels = new Map<string, ThinkingLevels>();
  /** The model menu from the latest session's options; null until the agent gave one. */
  private models: ModelOption[] | null = null;
  private probed: Promise<Probe> | null = null;

  constructor(
    private readonly spec: AcpAgentSpec,
    /** The user's environment variables for the agent. */
    private readonly userEnv: EnvSource = NO_ENV,
  ) {
    this.id = spec.id;
    this.label = spec.label;
  }

  /** Starts the agent in `cwd` and greets it. `handlers` adds what this app answers. */
  private async start(
    cwd: string,
    handlers: (app: ClientApp) => ClientApp = (app) => app,
  ): Promise<AgentProcess> {
    const launch = await this.spec.launch();
    if (!launch) {
      throw new Error(this.spec.notFound());
    }
    const child = spawn(launch.command, launch.args, {
      cwd,
      stdio: ["pipe", "pipe", "pipe"],
      env: mergeEnv(process.env, [AGENT_PRIVACY_ENV, await this.userEnv(), launch.env]),
      windowsHide: true,
    });
    await new Promise<void>((resolve, reject) => {
      child.once("spawn", () => resolve());
      child.once("error", reject);
    });
    child.stdin.on("error", () => undefined);
    const stderr: string[] = [];
    child.stderr.on("data", (chunk: Buffer) => {
      stderr.push(chunk.toString("utf8"));
      if (stderr.length > 40) stderr.shift();
    });

    const stream = acp.ndJsonStream(
      Writable.toWeb(child.stdin) as WritableStream<Uint8Array>,
      Readable.toWeb(child.stdout) as unknown as ReadableStream<Uint8Array>,
    );
    const connection = handlers(acp.client({ name: "flixa-app" })).connect(stream);
    child.once("exit", () => connection.close());
    try {
      const init = await connection.agent.request("initialize", {
        protocolVersion: acp.PROTOCOL_VERSION,
        clientCapabilities: {
          fs: { readTextFile: true, writeTextFile: true },
          terminal: false,
          // The agent tells when it summarizes the conversation.
          session: { compaction: {} },
        },
        clientInfo: { name: "flixa-app", title: "Deni AI Flixa App", version: "0" },
      });
      return { child, connection, init, stderr };
    } catch (error) {
      child.kill();
      throw this.startError(error, stderr);
    }
  }

  private startError(error: unknown, stderr: readonly string[]): Error {
    const tail = stderrTail(stderr);
    return new Error(
      `${this.label} did not start: ${errorMessage(error)}${tail ? `\n${tail}` : ""}`,
      { cause: error },
    );
  }

  private notSignedIn(cause: unknown): Error {
    // What was read before no longer holds: the next status asks the agent again.
    this.probed = null;
    this.spec.onChanged?.();
    const hint = this.spec.signInHint ?? tm("agentSignInHint");
    return new Error(`${this.label} is not signed in. ${hint}`, { cause });
  }

  /**
   * Takes in a session's options. True when the model menu is no longer the one given out
   * before.
   */
  private learn(options: readonly acp.SessionConfigOption[], fresh: boolean): boolean {
    rememberLevels(this.levels, options, fresh);
    const models = modelsFromConfig(options, this.levels);
    if (models.length === 0 || JSON.stringify(models) === JSON.stringify(this.models)) {
      return false;
    }
    this.models = models;
    return true;
  }

  /**
   * Asks the agent, in a session that gets no message, for its options and whether it is
   * signed in. One answer serves every caller until the provider restarts.
   */
  private probe(): Promise<Probe> {
    if (!this.probed) {
      const probing = this.ask().catch((): Probe => ({ signedIn: true, failed: true }));
      this.probed = probing;
      void probing.then((result) => {
        if (!result.signedIn || result.failed) {
          // The user may sign in or install the agent outside of the app at any time.
          setTimeout(() => {
            if (this.probed === probing) {
              this.probed = null;
            }
          }, PROBE_RETRY_MS).unref();
        }
      });
    }
    return this.probed;
  }

  private async ask(): Promise<Probe> {
    const cwd = tmpdir();
    const starting = this.start(cwd);
    const asking = async (): Promise<Probe> => {
      const agent = await starting;
      try {
        const created = await agent.connection.agent.request("session/new", {
          cwd,
          mcpServers: [],
        });
        this.learn(created.configOptions ?? [], true);
        if (agent.init.agentCapabilities?.sessionCapabilities?.close) {
          await agent.connection.agent
            .request("session/close", { sessionId: created.sessionId })
            .catch(() => undefined);
        }
        return { signedIn: true };
      } catch (error) {
        if (isAuthRequired(error)) {
          return { signedIn: false };
        }
        throw error;
      }
    };
    try {
      return await withTimeout(asking(), PROBE_TIMEOUT_MS, `${this.label} did not answer.`);
    } finally {
      void starting.then(
        (agent) => agent.child.kill(),
        () => undefined,
      );
    }
  }

  async status(): Promise<ProviderStatus> {
    const launch = await this.spec.launch();
    if (!launch) {
      return { state: "unavailable", detail: this.spec.notFound() };
    }
    if (this.spec.probe && !(await this.probe()).signedIn) {
      return { state: "signed_out", detail: this.spec.signInHint };
    }
    return { state: "ready", detail: this.spec.found(launch) };
  }

  async listModels(): Promise<ModelOption[]> {
    if (!this.models && this.spec.probe) {
      await this.probe();
    }
    return this.models ?? [{ id: AGENT_DEFAULT_MODEL, label: "Agent default" }];
  }

  /**
   * Runs the agent's own sign-in (`authenticate`): the agent opens its page in the browser
   * and keeps what it gets; this app sees none of it. Resolves once the agent says it is
   * signed in.
   */
  async signIn(): Promise<void> {
    const agent = await this.start(tmpdir());
    try {
      // A terminal sign-in is the agent's own program run for the user; it is never sent here.
      const methods = (agent.init.authMethods ?? []).filter(
        (method) => !("type" in method && method.type === "terminal"),
      );
      const method = methods.find((entry) => entry.id === this.spec.authMethod) ?? methods[0];
      if (!method) {
        throw new Error(
          `${this.label} offers no sign-in that can be started from here. Use its own sign-in command in a terminal.`,
        );
      }
      await withTimeout(
        agent.connection.agent.request("authenticate", { methodId: method.id }),
        SIGN_IN_TIMEOUT_MS,
        "The sign-in was not finished in time.",
      );
    } finally {
      agent.child.kill();
      this.probed = null;
      this.spec.onChanged?.();
    }
  }

  private async open(
    threadId: string,
    folders: readonly string[],
    savedSessionId: string | undefined,
  ): Promise<LiveSession> {
    const [cwd = "", ...extraDirs] = folders;
    const existing = this.sessions.get(threadId);
    if (
      existing &&
      existing.child.exitCode === null &&
      existing.cwd === cwd &&
      // An agent that was told the project's other folders is told again when they change.
      (existing.sentDirs === null || sameList(existing.sentDirs, extraDirs))
    ) {
      return existing;
    }
    existing?.child.kill();
    this.sessions.delete(threadId);

    // The agent may write before its session is known here; nothing listens until then.
    const holder: { live: LiveSession | null } = { live: null };
    const guard = (path: string, forWrite: boolean) =>
      resolveGuardedPath(path, cwd, holder.live?.roots ?? [cwd], forWrite).absolute;
    const agent = await this.start(cwd, (app) =>
      app
        .onNotification("session/update", ({ params }) => {
          if (holder.live) {
            this.onUpdate(holder.live, params.update);
          }
        })
        .onRequest("session/request_permission", ({ params }) =>
          this.onPermission(holder.live, params),
        )
        .onRequest("fs/read_text_file", async ({ params }) => {
          const text = await readFile(guard(params.path, false), "utf8");
          if (params.line == null && params.limit == null) {
            return { content: text };
          }
          const lines = text.split("\n");
          const start = Math.max(0, (params.line ?? 1) - 1);
          const end = params.limit == null ? undefined : start + params.limit;
          return { content: lines.slice(start, end).join("\n") };
        })
        .onRequest("fs/write_text_file", async ({ params }) => {
          const path = guard(params.path, true);
          await mkdir(dirname(path), { recursive: true });
          await writeFile(path, params.content, "utf8");
          return {};
        }),
    );

    const capabilities = agent.init.agentCapabilities;
    const takesDirs = Boolean(capabilities?.sessionCapabilities?.additionalDirectories);
    const session: acp.NewSessionRequest = {
      cwd,
      mcpServers: [],
      ...(takesDirs && extraDirs.length > 0 ? { additionalDirectories: extraDirs } : {}),
    };
    let sessionId = "";
    let configOptions: acp.SessionConfigOption[] = [];
    let fresh = false;
    try {
      if (savedSessionId) {
        try {
          // Resuming reopens the conversation as it is. Loading replays its history as
          // updates; nothing is listening yet, so they are ignored.
          const reopened = capabilities?.sessionCapabilities?.resume
            ? await agent.connection.agent.request("session/resume", {
                sessionId: savedSessionId,
                ...session,
              })
            : capabilities?.loadSession
              ? await agent.connection.agent.request("session/load", {
                  sessionId: savedSessionId,
                  ...session,
                })
              : null;
          if (reopened) {
            sessionId = savedSessionId;
            configOptions = reopened.configOptions ?? [];
          }
        } catch {
          sessionId = "";
        }
      }
      if (!sessionId) {
        const created = await agent.connection.agent.request("session/new", session);
        sessionId = created.sessionId;
        configOptions = created.configOptions ?? [];
        fresh = true;
      }
    } catch (error) {
      agent.child.kill();
      throw isAuthRequired(error) ? this.notSignedIn(error) : this.startError(error, agent.stderr);
    }

    const live: LiveSession = {
      ...agent,
      sessionId,
      cwd,
      roots: [...folders],
      sentDirs: takesDirs ? extraDirs : null,
      context: null,
      acceptsImages: capabilities?.promptCapabilities?.image === true,
      configOptions,
      summaries: new Map(),
    };
    holder.live = live;
    agent.child.once("exit", () => {
      if (this.sessions.get(threadId) === live) {
        this.sessions.delete(threadId);
      }
    });
    this.sessions.set(threadId, live);
    if (this.learn(configOptions, fresh)) {
      this.spec.onChanged?.();
    }
    return live;
  }

  /**
   * Sets the thread's model and thinking level in the session, where the agent offers them
   * and they are not already set. The model goes first: the levels are the model's.
   */
  private async choose(live: LiveSession, thread: Thread): Promise<void> {
    const wanted = [
      ["model", thread.model === AGENT_DEFAULT_MODEL ? undefined : thread.model],
      ["thought_level", thread.effort],
    ] as const;
    let changed = false;
    for (const [category, value] of wanted) {
      const select = value ? findSelect(live.configOptions, category) : undefined;
      if (
        !select ||
        !value ||
        select.currentValue === value ||
        !selectValues(select).some((option) => option.value === value)
      ) {
        continue;
      }
      const response = await live.connection.agent.request("session/set_config_option", {
        sessionId: live.sessionId,
        configId: select.id,
        value,
      });
      live.configOptions = response.configOptions;
      changed = true;
    }
    if (changed && this.learn(live.configOptions, false)) {
      this.spec.onChanged?.();
    }
  }

  private onUpdate(live: LiveSession, update: acp.SessionUpdate): void {
    if (update.sessionUpdate === "config_option_update") {
      // The agent changed its options itself (another model's levels, a new model).
      live.configOptions = update.configOptions;
      if (this.learn(live.configOptions, false)) {
        this.spec.onChanged?.();
      }
      return;
    }
    const context = live.context;
    if (!context) {
      return;
    }
    switch (update.sessionUpdate) {
      case "agent_message_chunk":
        context.emit({ type: "text_delta", delta: textOf(update.content) });
        return;
      case "agent_thought_chunk":
        context.emit({ type: "reasoning_delta", delta: textOf(update.content) });
        return;
      case "session_info_update":
        // The agent names its own session; that is the thread's title.
        if (update.title) {
          context.suggestTitle(update.title);
        }
        return;
      case "compaction_update": {
        if (update.summary !== undefined) {
          live.summaries.set(update.compactionId, (update.summary ?? []).map(textOf).join(""));
        }
        context.emit({
          type: "compaction",
          id: update.compactionId,
          status: compactionStatus(update.status),
          summary: live.summaries.get(update.compactionId) || undefined,
          note: update.error ?? (update.status === "cancelled" ? "It was cancelled." : undefined),
        });
        return;
      }
      case "compaction_summary_chunk": {
        const known = live.summaries.get(update.compactionId);
        const summary = (known ?? "") + textOf(update.content);
        live.summaries.set(update.compactionId, summary);
        // A chunk for a compaction not seen yet begins one; a later update sets its state.
        if (known === undefined) {
          context.emit({ type: "compaction", id: update.compactionId, status: "running" });
        }
        return;
      }
      case "usage_update":
        context.emit({ type: "usage", contextTokens: update.used, contextWindow: update.size });
        return;
      case "tool_call":
        context.emit({
          type: "tool_started",
          callId: update.toolCallId,
          name: update.kind ?? "tool",
          title: update.title,
          ...commandInput(update.kind, update.rawInput),
        });
        if (update.status === "completed" || update.status === "failed") {
          context.emit({
            type: "tool_finished",
            callId: update.toolCallId,
            status: update.status === "failed" ? "failed" : "done",
            output: toolContentText(update.content) ?? "",
          });
        }
        return;
      case "tool_call_update": {
        context.emit({
          type: "tool_started",
          callId: update.toolCallId,
          name: update.kind ?? "tool",
          title: update.title ?? update.toolCallId,
          ...commandInput(update.kind, update.rawInput),
        });
        const output = toolContentText(update.content);
        if (update.status === "completed" || update.status === "failed") {
          context.emit({
            type: "tool_finished",
            callId: update.toolCallId,
            status: update.status === "failed" ? "failed" : "done",
            output: output ?? "",
          });
        } else if (output) {
          context.emit({ type: "tool_output", callId: update.toolCallId, output });
        }
        return;
      }
      default:
        return;
    }
  }

  private async onPermission(
    live: LiveSession | null,
    params: acp.RequestPermissionRequest,
  ): Promise<acp.RequestPermissionResponse> {
    const context = live?.context;
    const pick = (kinds: acp.PermissionOptionKind[]) =>
      params.options.find((option) => kinds.includes(option.kind));
    const allow = pick(["allow_once", "allow_always"]);
    const reject = pick(["reject_once", "reject_always"]);
    if (!context) {
      return { outcome: { outcome: "cancelled" } };
    }
    const call = params.toolCall;
    context.emit({
      type: "tool_started",
      callId: call.toolCallId,
      name: call.kind ?? "tool",
      title: call.title ?? call.toolCallId,
      ...commandInput(call.kind, call.rawInput),
    });
    const allowed = AUTO_ALLOWED[context.thread.approval];
    const autoAllow = allowed === "all" || (call.kind ? allowed.has(call.kind) : false);
    const approved =
      autoAllow ||
      (await context.requestApproval(
        call.toolCallId,
        call.title ?? "The agent asks to run a tool.",
        // An agent says what kind of tool it is, not what it runs: a command is not
        // told from the next one, so only the other kinds can be remembered.
        call.kind && call.kind !== "execute" ? approvalKey(call.kind, {}) : null,
      ));
    if (approved && allow) {
      return { outcome: { outcome: "selected", optionId: allow.optionId } };
    }
    if (!approved && reject) {
      return { outcome: { outcome: "selected", optionId: reject.optionId } };
    }
    return { outcome: { outcome: "cancelled" } };
  }

  async run(context: RunContext): Promise<RunOutcome> {
    const { thread, project, signal } = context;
    // Folders added to or taken out of the project since the last turn apply from this one.
    const folders = projectFolders(project);
    const live = await this.open(thread.id, folders, context.state.acpSessionId);
    live.roots = folders;
    if (context.images.length > 0 && !live.acceptsImages) {
      throw new Error(`${this.label} does not accept images.`);
    }
    live.context = context;
    const cancel = () => {
      void live.connection.agent
        .notify("session/cancel", { sessionId: live.sessionId })
        .catch(() => undefined);
    };
    signal.addEventListener("abort", cancel, { once: true });
    const prompt: acp.ContentBlock[] = [
      ...(context.prompt ? [{ type: "text" as const, text: context.prompt }] : []),
      ...context.images.map((image) => ({
        type: "image" as const,
        data: image.base64,
        mimeType: image.mediaType,
      })),
    ];
    try {
      await this.choose(live, thread);
      const response = await live.connection.agent.request("session/prompt", {
        sessionId: live.sessionId,
        prompt,
      });
      return {
        state: { ...context.state, acpSessionId: live.sessionId },
        status: response.stopReason === "cancelled" || signal.aborted ? "cancelled" : "completed",
      };
    } catch (error) {
      if (signal.aborted) {
        return { state: { ...context.state, acpSessionId: live.sessionId }, status: "cancelled" };
      }
      if (isAuthRequired(error)) {
        throw this.notSignedIn(error);
      }
      const tail = stderrTail(live.stderr);
      throw new Error(`${errorMessage(error)}${tail ? `\n${tail}` : ""}`, { cause: error });
    } finally {
      live.context = null;
      signal.removeEventListener("abort", cancel);
    }
  }

  forgetThread(threadId: string): void {
    this.sessions.get(threadId)?.child.kill();
    this.sessions.delete(threadId);
  }

  restart(): void {
    this.dispose();
    // Another executable or account may offer other models.
    this.probed = null;
    this.models = null;
    this.levels.clear();
  }

  dispose(): void {
    for (const live of this.sessions.values()) {
      live.child.kill();
    }
    this.sessions.clear();
  }
}
