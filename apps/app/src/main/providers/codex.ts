import { tm } from "../messages";
import { approvalKey, shellApprovalKey } from "./approval-key";
import { spawn } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import type {
  AgentUsage,
  ApprovalLevel,
  ModelOption,
  ProviderId,
  ProviderStatus,
} from "../../shared/types";
import { codexContextParts } from "./context-parts";
import { codexUsage, currentUsage, mergeUsage } from "./usage";
import type { RunImage } from "../attachments";
import {
  AGENT_PRIVACY_ENV,
  describeLaunch,
  mergeEnv,
  resolveCli,
  type Launch,
} from "../executables";
import { RpcError, StdioRpc } from "../jsonrpc";
import { cleanTitle, pickLightModel, TITLE_INSTRUCTIONS, titleRequest } from "../titles";
import {
  errorMessage,
  NO_ENV,
  type EnvSource,
  type Provider,
  type RunContext,
  type RunOutcome,
  type SteerMessage,
  type TitleRequest,
} from "./types";

/**
 * Codex through `codex app-server` (JSON-RPC over stdio), the interface OpenAI documents
 * for products that embed Codex. Codex runs its own tools in its sandbox and uses its own
 * sign-in (ChatGPT plan or API key); this app shows the transcript and answers approvals.
 */

/** Config overrides for every app-server this app starts: no usage analytics or feedback upload. */
export const CODEX_PRIVACY_CONFIG: readonly string[] = [
  "analytics.enabled=false",
  "feedback.enabled=false",
];

const LOGIN_TIMEOUT_MS = 10 * 60 * 1_000;

/** What Codex's light models are called, best first; they write thread titles. */
const LIGHT_MODELS: readonly RegExp[] = [/luna/, /nano/, /mini/];

type AskForApproval = "untrusted" | "on-request" | "never";

type SandboxPolicy =
  | { type: "dangerFullAccess" }
  | { type: "readOnly"; networkAccess: boolean }
  | {
      type: "workspaceWrite";
      writableRoots: string[];
      networkAccess: boolean;
      excludeTmpdirEnvVar: boolean;
      excludeSlashTmp: boolean;
    };

export function codexPolicy(
  level: ApprovalLevel,
  cwd: string,
  /** The project's additional folders: writable wherever the workspace is. */
  extraPaths: readonly string[] = [],
): { approvalPolicy: AskForApproval; sandboxPolicy: SandboxPolicy } {
  const workspaceWrite: SandboxPolicy = {
    type: "workspaceWrite",
    writableRoots: [cwd, ...extraPaths],
    networkAccess: false,
    excludeTmpdirEnvVar: false,
    excludeSlashTmp: false,
  };
  switch (level) {
    // Read-only sandbox: every edit and every command that needs more asks.
    case "manual":
      return {
        approvalPolicy: "untrusted",
        sandboxPolicy: { type: "readOnly", networkAccess: false },
      };
    // Edits inside the project run; untrusted commands ask.
    case "safe":
      return { approvalPolicy: "untrusted", sandboxPolicy: workspaceWrite };
    // Codex decides when to ask, inside the workspace sandbox.
    case "auto":
      return { approvalPolicy: "on-request", sandboxPolicy: workspaceWrite };
    case "full":
      return { approvalPolicy: "never", sandboxPolicy: { type: "dangerFullAccess" } };
  }
}

interface CodexItem {
  type: string;
  id: string;
  text?: string;
  command?: string;
  status?: string;
  aggregatedOutput?: string | null;
  exitCode?: number | null;
  changes?: Array<{ path: string; diff: string }>;
  server?: string;
  tool?: string;
  error?: { message?: string } | null;
  result?: unknown;
  query?: string;
}

interface CodexModel {
  id: string;
  model: string;
  displayName: string;
  hidden: boolean;
  isDefault?: boolean;
  supportedReasoningEfforts?: Array<{ reasoningEffort: string }>;
  defaultReasoningEffort?: string;
}

/** What a Codex thread's notifications and approval requests are routed to. */
interface TurnSink {
  notification(method: string, params: Record<string, unknown>): void;
  approval(method: string, params: Record<string, unknown>): Promise<unknown>;
}

/** The one turn of a title thread: keeps the reply's text and approves nothing. */
class TitleTurn implements TurnSink {
  turnId: string | null = null;
  /** Codex reported the turn's end. */
  finished = false;
  private streamed = "";
  private completed = "";
  private settle!: (text: string | null) => void;
  readonly done = new Promise<string | null>((resolve) => {
    this.settle = resolve;
  });

  notification(method: string, params: Record<string, unknown>): void {
    switch (method) {
      case "item/agentMessage/delta":
        this.streamed += String(params["delta"] ?? "");
        return;
      case "error":
        // Also one Codex would retry: a title is not worth the wait, another model is asked.
        this.settle(null);
        return;
      case "item/completed": {
        const item = params["item"] as CodexItem | undefined;
        if (item?.type === "agentMessage" && item.text) {
          this.completed = item.text;
        }
        return;
      }
      case "turn/completed": {
        const turn = params["turn"] as { status?: string } | undefined;
        this.finished = true;
        this.settle(turn?.status === "completed" ? this.completed || this.streamed : null);
        return;
      }
      default:
        return;
    }
  }

  async approval(): Promise<unknown> {
    return { decision: "decline" };
  }
}

/** One running turn: routes notifications and approval requests to its run context. */
class TurnHandler implements TurnSink {
  turnId: string | null = null;
  private readonly streamedText = new Set<string>();
  private readonly outputs = new Map<string, string>();
  private readonly started = new Set<string>();
  private failure: string | null = null;
  /** Codex reported a compaction as an item, so its older notice of the same is not needed. */
  private compactionItems = false;
  private compactions = 0;
  private settle!: (status: "completed" | "cancelled" | "failed") => void;
  readonly done = new Promise<"completed" | "cancelled" | "failed">((resolve) => {
    this.settle = resolve;
  });

  constructor(readonly context: RunContext) {}

  get error(): string | null {
    return this.failure;
  }

  /** `input`: what the call was given in full, where the title shortens it (a command). */
  private startTool(id: string, name: string, title: string, input?: string): void {
    if (!this.started.has(id)) {
      this.started.add(id);
      this.context.emit({
        type: "tool_started",
        callId: id,
        name,
        title,
        ...(input?.trim() ? { input } : {}),
      });
    }
  }

  notification(method: string, params: Record<string, unknown>): void {
    switch (method) {
      case "item/agentMessage/delta": {
        this.streamedText.add(String(params["itemId"]));
        this.context.emit({ type: "text_delta", delta: String(params["delta"] ?? "") });
        return;
      }
      case "item/reasoning/summaryTextDelta":
      case "item/reasoning/textDelta":
        this.context.emit({ type: "reasoning_delta", delta: String(params["delta"] ?? "") });
        return;
      case "item/commandExecution/outputDelta":
      case "item/fileChange/outputDelta": {
        const id = String(params["itemId"]);
        const output = (this.outputs.get(id) ?? "") + String(params["delta"] ?? "");
        this.outputs.set(id, output);
        this.context.emit({ type: "tool_output", callId: id, output });
        return;
      }
      case "item/started":
        this.itemStarted(params["item"] as CodexItem);
        return;
      case "item/completed":
        this.itemCompleted(params["item"] as CodexItem);
        return;
      case "thread/tokenUsage/updated": {
        const tokenUsage = params["tokenUsage"] as
          | {
              last?: { inputTokens?: number; outputTokens?: number; totalTokens?: number };
              modelContextWindow?: number | null;
            }
          | undefined;
        const usage = tokenUsage?.last;
        this.context.emit({
          type: "usage",
          inputTokens: usage?.inputTokens,
          outputTokens: usage?.outputTokens,
          // The last request and its reply: what the thread holds now.
          contextTokens:
            usage?.totalTokens ??
            (usage?.inputTokens === undefined
              ? undefined
              : usage.inputTokens + (usage.outputTokens ?? 0)),
          contextWindow: tokenUsage?.modelContextWindow ?? undefined,
          contextParts: codexContextParts(usage),
        });
        return;
      }
      // The notice older versions send instead of a `contextCompaction` item.
      case "thread/compacted": {
        if (!this.compactionItems) {
          this.compactions += 1;
          this.context.emit({
            type: "compaction",
            id: `compacted-${this.compactions}`,
            status: "done",
          });
        }
        return;
      }
      case "error": {
        if (params["willRetry"] !== true) {
          const error = params["error"] as { message?: string } | undefined;
          this.failure = error?.message ?? "Codex reported an error.";
        }
        return;
      }
      case "turn/completed": {
        const turn = params["turn"] as { status?: string; error?: { message?: string } | null };
        if (turn?.status === "failed") {
          this.failure = turn.error?.message ?? this.failure ?? "The Codex turn failed.";
          this.settle("failed");
        } else {
          this.settle(turn?.status === "interrupted" ? "cancelled" : "completed");
        }
        return;
      }
      default:
        return;
    }
  }

  private itemStarted(item: CodexItem): void {
    switch (item.type) {
      case "commandExecution":
        this.startTool(item.id, "Bash", `$ ${firstLine(item.command ?? "")}`, item.command);
        return;
      case "fileChange":
        this.startTool(
          item.id,
          "Edit",
          `Edit ${(item.changes ?? []).map((c) => c.path).join(", ")}`,
        );
        return;
      case "mcpToolCall":
        this.startTool(item.id, "MCP", `${item.server ?? "mcp"}.${item.tool ?? "tool"}`);
        return;
      case "webSearch":
        this.startTool(item.id, "WebSearch", `Search ${item.query ?? ""}`.trim());
        return;
      case "contextCompaction":
        this.compactionItems = true;
        this.context.emit({ type: "compaction", id: item.id, status: "running" });
        return;
      default:
        return;
    }
  }

  private itemCompleted(item: CodexItem): void {
    switch (item.type) {
      case "contextCompaction":
        this.compactionItems = true;
        this.context.emit({ type: "compaction", id: item.id, status: "done" });
        return;
      case "agentMessage":
        // Without streamed deltas, show the whole message now.
        if (!this.streamedText.has(item.id) && item.text) {
          this.context.emit({ type: "text_delta", delta: item.text });
        }
        return;
      case "commandExecution":
        this.itemStarted(item);
        this.context.emit({
          type: "tool_finished",
          callId: item.id,
          status: toolStatus(item.status),
          output: item.aggregatedOutput ?? this.outputs.get(item.id) ?? "",
        });
        return;
      case "fileChange":
        this.itemStarted(item);
        this.context.emit({
          type: "tool_finished",
          callId: item.id,
          status: toolStatus(item.status),
          output: (item.changes ?? []).map((change) => change.diff).join("\n"),
        });
        return;
      case "mcpToolCall":
      case "webSearch":
        this.itemStarted(item);
        this.context.emit({
          type: "tool_finished",
          callId: item.id,
          status: toolStatus(item.status),
          output:
            item.error?.message ??
            (item.result === undefined ? "" : JSON.stringify(item.result, null, 2)),
        });
        return;
      default:
        return;
    }
  }

  async approval(method: string, params: Record<string, unknown>): Promise<unknown> {
    const itemId = String(params["itemId"]);
    const reason = typeof params["reason"] === "string" ? params["reason"] : undefined;
    if (method === "item/commandExecution/requestApproval") {
      const command = typeof params["command"] === "string" ? params["command"] : "";
      this.startTool(itemId, "Bash", `$ ${firstLine(command)}`, command);
      const approved = await this.context.requestApproval(
        itemId,
        reason ?? `Run: ${command}`,
        shellApprovalKey(command),
      );
      return { decision: approved ? "accept" : "decline" };
    }
    this.startTool(itemId, "Edit", "Edit files");
    const approved = await this.context.requestApproval(
      itemId,
      reason ?? "Codex wants to change files.",
      approvalKey("Edit", {}),
    );
    return { decision: approved ? "accept" : "decline" };
  }
}

/** A message as Codex takes it; attached images are read from their saved files. */
function userInput(text: string, images: readonly RunImage[]): unknown[] {
  return [
    ...(text ? [{ type: "text", text, text_elements: [] }] : []),
    ...images.map((image) => ({ type: "localImage", path: image.path })),
  ];
}

function toolStatus(status: string | undefined): "done" | "failed" | "denied" {
  if (status === "declined") return "denied";
  if (status === "failed") return "failed";
  return "done";
}

function firstLine(text: string): string {
  const line = text.split(/\r?\n/)[0] ?? "";
  return line.length > 80 ? `${line.slice(0, 77)}…` : line;
}

/**
 * Codex's npm package ships `bin/codex.js`, which only finds the native `codex.exe` in its
 * platform package and spawns it. Run through that launcher from this windowless app,
 * Windows opens a console window for `codex.exe`. Starting the binary itself, hidden,
 * avoids it. Returns null when `launch` is not the JavaScript launcher or the binary is
 * not where the launcher would look.
 */
export function nativeCodexLaunch(launch: Launch, arch: string = process.arch): Launch | null {
  const script = launch.args[0];
  if (!launch.env?.["ELECTRON_RUN_AS_NODE"] || !script) {
    return null;
  }
  const target = arch === "arm64" ? "aarch64-pc-windows-msvc" : "x86_64-pc-windows-msvc";
  const platformPackage = `codex-win32-${arch === "arm64" ? "arm64" : "x64"}`;
  let packageRoot: string;
  try {
    // pnpm links the package into place; its real folder has the platform package beside it.
    packageRoot = realpathSync(join(dirname(script), ".."));
  } catch {
    return null;
  }
  const packageDirs = [
    join(packageRoot, "..", platformPackage),
    join(packageRoot, "node_modules", "@openai", platformPackage),
    ...(launch.env["NODE_PATH"] ?? "")
      .split(delimiter)
      .filter(Boolean)
      .map((dir) => join(dir, "@openai", platformPackage)),
    // Older releases keep the binaries inside the main package.
    packageRoot,
  ];
  for (const dir of packageDirs) {
    for (const layout of ["bin", "codex"]) {
      const binary = join(dir, "vendor", target, layout, "codex.exe");
      if (existsSync(binary)) {
        return {
          command: binary,
          args: [],
          // What the launcher sets, so Codex knows how it was installed.
          env: { CODEX_MANAGED_PACKAGE_ROOT: packageRoot, CODEX_MANAGED_BY_NPM: "1" },
        };
      }
    }
  }
  return null;
}

export class CodexProvider implements Provider {
  readonly id: ProviderId;
  label: string;
  readonly kind = "agent" as const;
  private readonly userEnv: EnvSource;
  private rpc: StdioRpc | null = null;
  /** The plan limits Codex last reported. */
  private rateLimits: AgentUsage | null = null;
  private starting: Promise<StdioRpc> | null = null;
  private readonly loadedThreads = new Set<string>();
  private readonly turns = new Map<string, TurnSink>();
  /** This app's thread id -> its turn in progress, for `steer`. */
  private readonly running = new Map<string, { codexThreadId: string; handler: TurnHandler }>();
  private readonly loginWaiters = new Map<string, (ok: boolean, error: string | null) => void>();
  private stderr: string[] = [];

  constructor(
    private readonly configuredPath: () => Promise<string>,
    private readonly version: string,
    private readonly onAccountChanged: () => void,
    /** Which provider this is (Codex can be added again), and the user's variables for it. */
    identity: { id?: ProviderId; label?: string; env?: EnvSource } = {},
  ) {
    this.id = identity.id ?? "codex";
    this.label = identity.label ?? "Codex";
    this.userEnv = identity.env ?? NO_ENV;
  }

  private async launch(): Promise<Launch | null> {
    const launch = resolveCli({
      configured: await this.configuredPath(),
      name: "codex",
      npmPackage: { name: "@openai/codex", bin: "bin/codex.js" },
      // A PATH the user set for Codex is also where it is looked for.
      env: mergeEnv(process.env, [await this.userEnv()]),
    });
    return launch && process.platform === "win32" ? (nativeCodexLaunch(launch) ?? launch) : launch;
  }

  private async connection(): Promise<StdioRpc> {
    if (this.rpc?.alive) {
      return this.rpc;
    }
    this.starting ??= this.start().finally(() => {
      this.starting = null;
    });
    return this.starting;
  }

  private async start(): Promise<StdioRpc> {
    const launch = await this.launch();
    if (!launch) {
      throw new Error(
        "Codex was not found. Install it (npm i -g @openai/codex) or set its path in Settings.",
      );
    }
    const args = [
      ...launch.args,
      "app-server",
      ...CODEX_PRIVACY_CONFIG.flatMap((value) => ["-c", value]),
    ];
    const child = spawn(launch.command, args, {
      stdio: ["pipe", "pipe", "pipe"],
      env: mergeEnv(process.env, [AGENT_PRIVACY_ENV, await this.userEnv(), launch.env]),
      windowsHide: true,
    });
    this.stderr = [];
    child.stderr.on("data", (chunk: Buffer) => {
      this.stderr.push(chunk.toString("utf8"));
      if (this.stderr.length > 40) this.stderr.shift();
    });
    const spawned = new Promise<void>((resolve, reject) => {
      child.once("spawn", () => resolve());
      child.once("error", reject);
    });
    await spawned;

    const rpc = new StdioRpc(child, {
      onNotification: (method, params) => this.onNotification(method, params),
      onRequest: (method, params) => this.onRequest(method, params),
    });
    void rpc.closed.then(() => {
      if (this.rpc === rpc) {
        this.rpc = null;
        this.loadedThreads.clear();
      }
    });
    await rpc.request("initialize", {
      clientInfo: { name: "flixa-app", title: "Deni AI Flixa App", version: this.version },
      capabilities: null,
    });
    rpc.notify("initialized");
    this.rpc = rpc;
    return rpc;
  }

  private onNotification(method: string, raw: unknown): void {
    const params = (raw ?? {}) as Record<string, unknown>;
    if (method === "account/login/completed") {
      const loginId = String(params["loginId"] ?? "");
      this.loginWaiters.get(loginId)?.(
        params["success"] === true,
        (params["error"] as string) ?? null,
      );
      this.loginWaiters.delete(loginId);
      this.onAccountChanged();
      return;
    }
    if (method === "account/updated") {
      // Another account has other limits.
      this.rateLimits = null;
      this.onAccountChanged();
      return;
    }
    // Codex sends this as its requests are answered; it may leave out what did not change.
    if (method === "account/rateLimits/updated") {
      this.rateLimits = mergeUsage(this.rateLimits, codexUsage(params["rateLimits"]));
      return;
    }
    const threadId = params["threadId"];
    if (typeof threadId === "string") {
      this.turns.get(threadId)?.notification(method, params);
    }
  }

  private async onRequest(method: string, raw: unknown): Promise<unknown> {
    const params = (raw ?? {}) as Record<string, unknown>;
    const handler =
      typeof params["threadId"] === "string" ? this.turns.get(params["threadId"]) : undefined;
    if (
      handler &&
      (method === "item/commandExecution/requestApproval" ||
        method === "item/fileChange/requestApproval")
    ) {
      return handler.approval(method, params);
    }
    throw new RpcError(`Flixa App does not support ${method}.`, -32601);
  }

  async status(): Promise<ProviderStatus> {
    const launch = await this.launch();
    if (!launch) {
      return {
        state: "unavailable",
        detail: tm("codexNotFound"),
      };
    }
    try {
      const rpc = await this.connection();
      const result = await rpc.request<{
        account: { type: string; email?: string | null; planType?: string } | null;
      }>("account/read", { refreshToken: false });
      const account = result.account;
      if (!account) {
        return { state: "signed_out", detail: tm("codexSignIn") };
      }
      const who =
        account.type === "chatgpt"
          ? `ChatGPT${account.planType ? ` (${account.planType})` : ""}${account.email ? ` · ${account.email}` : ""}`
          : account.type === "apiKey"
            ? tm("codexApiKey")
            : account.type;
      return {
        state: "ready",
        detail: tm("codexReady", { who, program: describeLaunch(launch) }),
      };
    } catch (error) {
      return {
        state: "unavailable",
        detail: tm("codexDidNotStart", { error: errorMessage(error) }),
      };
    }
  }

  /**
   * The ChatGPT plan's limits, read by Codex with its own sign-in. Null with an API key
   * (no plan limits) and while signed out or not installed.
   */
  async planUsage(): Promise<AgentUsage | null> {
    if (!(await this.launch())) {
      return null;
    }
    try {
      const rpc = await this.connection();
      const result = await rpc.request<{ rateLimits?: unknown }>("account/rateLimits/read");
      this.rateLimits = mergeUsage(this.rateLimits, codexUsage(result.rateLimits));
    } catch {
      // What Codex last reported still stands.
    }
    return currentUsage(this.rateLimits);
  }

  /** Codex's own ChatGPT sign-in: returns the URL to open in the browser. */
  async startLogin(): Promise<{
    authUrl: string;
    done: Promise<{ ok: boolean; error: string | null }>;
  }> {
    const rpc = await this.connection();
    const result = await rpc.request<{ type: string; loginId?: string; authUrl?: string }>(
      "account/login/start",
      {
        type: "chatgpt",
      },
    );
    if (result.type !== "chatgpt" || !result.loginId || !result.authUrl) {
      throw new Error("Codex did not return a sign-in URL.");
    }
    const loginId = result.loginId;
    const done = new Promise<{ ok: boolean; error: string | null }>((resolve) => {
      const timer = setTimeout(() => {
        this.loginWaiters.delete(loginId);
        void rpc.request("account/login/cancel", { loginId }).catch(() => undefined);
        resolve({ ok: false, error: "Sign-in timed out." });
      }, LOGIN_TIMEOUT_MS);
      this.loginWaiters.set(loginId, (ok, error) => {
        clearTimeout(timer);
        resolve({ ok, error });
      });
    });
    return { authUrl: result.authUrl, done };
  }

  async logout(): Promise<void> {
    const rpc = await this.connection();
    await rpc.request("account/logout", undefined);
    this.onAccountChanged();
  }

  async listModels(): Promise<ModelOption[]> {
    try {
      const rpc = await this.connection();
      const result = await rpc.request<{ data: CodexModel[] }>("model/list", { limit: 100 });
      const models = result.data
        .filter((model) => !model.hidden)
        .map((model) => ({
          id: model.model,
          label: model.displayName,
          efforts: model.supportedReasoningEfforts?.map((effort) => effort.reasoningEffort),
          defaultEffort:
            typeof model.defaultReasoningEffort === "string"
              ? model.defaultReasoningEffort
              : undefined,
        }));
      return models.length > 0 ? models : [{ id: "default", label: "Default (Codex config)" }];
    } catch {
      return [{ id: "default", label: "Default (Codex config)" }];
    }
  }

  /**
   * One turn in a thread of its own on Codex's light model: read-only, never saved to
   * Codex's thread list, and told only to write a title. The thread's own model is asked
   * when the light one fails; a model provider set in Codex's config may not serve every
   * model Codex lists.
   */
  async generateTitle(request: TitleRequest): Promise<string | null> {
    const rpc = await this.connection();
    const listed = await rpc.request<{ data: CodexModel[] }>("model/list", { limit: 100 });
    const light = pickLightModel(
      LIGHT_MODELS,
      listed.data.filter((model) => !model.hidden).map((model) => model.model),
    );
    const own = request.model === "default" ? undefined : request.model;
    for (const model of new Set([light ?? own, own])) {
      if (request.signal.aborted) {
        return null;
      }
      const efforts = listed.data
        .find((candidate) => candidate.model === model)
        ?.supportedReasoningEfforts?.map((effort) => effort.reasoningEffort);
      const text = await this.titleTurn(rpc, request, model, efforts?.includes("low") ?? false);
      const title = text ? cleanTitle(text) : null;
      if (title) {
        return title;
      }
    }
    return null;
  }

  /** The reply of one title turn; null when it failed, was stopped, or said nothing. */
  private async titleTurn(
    rpc: StdioRpc,
    request: TitleRequest,
    model: string | undefined,
    lowEffort: boolean,
  ): Promise<string | null> {
    const { signal } = request;
    let threadId: string;
    try {
      const started = await rpc.request<{ thread: { id: string } }>("thread/start", {
        cwd: request.project.path,
        model,
        approvalPolicy: "never",
        sandbox: "read-only",
        baseInstructions: TITLE_INSTRUCTIONS,
        ephemeral: true,
      });
      threadId = started.thread.id;
    } catch {
      return null;
    }
    const turn = new TitleTurn();
    this.turns.set(threadId, turn);
    const interrupt = () => {
      if (turn.turnId) {
        void rpc
          .request("turn/interrupt", { threadId, turnId: turn.turnId })
          .catch(() => undefined);
      }
    };
    let resolveAborted: (value: null) => void = () => undefined;
    const aborted = new Promise<null>((resolve) => {
      resolveAborted = resolve;
    });
    const onAbort = () => resolveAborted(null);
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      const response = await rpc.request<{ turn: { id: string } }>("turn/start", {
        threadId,
        input: [{ type: "text", text: titleRequest(request.prompt), text_elements: [] }],
        cwd: request.project.path,
        approvalPolicy: "never",
        sandboxPolicy: { type: "readOnly", networkAccess: false },
        model,
        effort: lowEffort ? "low" : null,
      });
      turn.turnId = response.turn.id;
      return await Promise.race([turn.done, aborted, rpc.closed.then(() => null)]);
    } catch {
      return null;
    } finally {
      signal.removeEventListener("abort", onAbort);
      // Stops a turn that is still going: one that was aborted, or that Codex is retrying.
      if (!turn.finished) {
        interrupt();
      }
      this.turns.delete(threadId);
      // The thread did its one job; let the app-server drop it.
      void rpc.request("thread/unsubscribe", { threadId }).catch(() => undefined);
    }
  }

  async run(context: RunContext): Promise<RunOutcome> {
    const { thread, project, signal } = context;
    let rpc: StdioRpc;
    try {
      rpc = await this.connection();
    } catch (error) {
      throw new Error(`${errorMessage(error)}${this.stderrTail()}`, { cause: error });
    }
    const { approvalPolicy, sandboxPolicy } = codexPolicy(
      thread.approval,
      project.path,
      project.extraPaths,
    );
    const model = thread.model === "default" ? undefined : thread.model;

    let codexThreadId = context.state.codexThreadId;
    if (codexThreadId && !this.loadedThreads.has(codexThreadId)) {
      try {
        await rpc.request("thread/resume", {
          threadId: codexThreadId,
          cwd: project.path,
          model,
          approvalPolicy,
          excludeTurns: true,
        });
        this.loadedThreads.add(codexThreadId);
      } catch {
        // The saved Codex thread is gone; continue in a new one.
        codexThreadId = undefined;
      }
    }
    if (!codexThreadId) {
      const started = await rpc.request<{ thread: { id: string } }>("thread/start", {
        cwd: project.path,
        model,
        approvalPolicy,
        // Codex is told where it starts; the project's other folders it has to be told of.
        ...(project.extraPaths?.length
          ? {
              developerInstructions: `This project also includes these folders, which you may read and change like the working directory: ${project.extraPaths.join(", ")}`,
            }
          : {}),
      });
      codexThreadId = started.thread.id;
      this.loadedThreads.add(codexThreadId);
    }

    const handler = new TurnHandler(context);
    this.turns.set(codexThreadId, handler);
    const threadId = codexThreadId;
    this.running.set(thread.id, { codexThreadId, handler });
    const interrupt = () => {
      if (handler.turnId) {
        void rpc
          .request("turn/interrupt", { threadId, turnId: handler.turnId })
          .catch(() => undefined);
      }
    };
    signal.addEventListener("abort", interrupt, { once: true });

    try {
      const turn = await rpc.request<{ turn: { id: string } }>("turn/start", {
        threadId,
        input: userInput(context.prompt, context.images),
        cwd: project.path,
        approvalPolicy,
        sandboxPolicy,
        model,
        effort: thread.effort ?? null,
      });
      handler.turnId = turn.turn.id;
      if (signal.aborted) {
        interrupt();
      }
      const status = await Promise.race([handler.done, rpc.closed.then(() => "failed" as const)]);
      const state = { ...context.state, codexThreadId: threadId };
      if (status === "failed") {
        throw new Error(handler.error ?? `Codex stopped unexpectedly.${this.stderrTail()}`);
      }
      return { state, status: signal.aborted ? "cancelled" : status };
    } finally {
      signal.removeEventListener("abort", interrupt);
      this.turns.delete(threadId);
      if (this.running.get(thread.id)?.handler === handler) {
        this.running.delete(thread.id);
      }
    }
  }

  /** `turn/steer`: Codex adds the message to the turn; it refuses once the turn has ended. */
  async steer(threadId: string, message: SteerMessage): Promise<void> {
    const turn = this.running.get(threadId);
    if (!turn?.handler.turnId || !this.rpc) {
      throw new Error("Codex has not started this turn yet. Try again in a moment.");
    }
    await this.rpc.request("turn/steer", {
      threadId: turn.codexThreadId,
      expectedTurnId: turn.handler.turnId,
      input: userInput(message.text, message.images),
    });
    turn.handler.context.steered(message.id);
  }

  private stderrTail(): string {
    const tail = this.stderr.join("").trim().split(/\r?\n/).slice(-5).join("\n");
    return tail ? `\n${tail}` : "";
  }

  restart(): void {
    this.rateLimits = null;
    this.dispose();
  }

  dispose(): void {
    this.rpc?.dispose();
    this.rpc = null;
  }
}
