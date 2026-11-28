import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { Readable, Writable } from "node:stream";
import * as acp from "@agentclientprotocol/sdk";
import { resolveGuardedPath } from "@deniai/flixa-core/node";
import {
  projectFolders,
  type AcpAgentConfig,
  type AcpProviderId,
  type ApprovalLevel,
  type ModelOption,
  type ProviderStatus,
} from "../../shared/types";
import { findOnPath, mergeEnv, resolveCli } from "../executables";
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

interface LiveSession {
  child: ChildProcessWithoutNullStreams;
  connection: acp.ClientConnection;
  sessionId: string;
  cwd: string;
  /** The folders the agent's file requests may touch: `cwd` and the project's other folders. */
  roots: string[];
  /** The turn currently streaming into this session. */
  context: RunContext | null;
  /** The agent said it takes image content blocks. */
  acceptsImages: boolean;
  /** The summary of each compaction so far, by its id: it arrives in pieces. */
  summaries: Map<string, string>;
  stderr: string[];
}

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

/**
 * Any agent that speaks the Agent Client Protocol over stdio (for example Gemini CLI with
 * its ACP flag). The agent runs its own tools and sign-in; this app shows the transcript,
 * answers permission requests, and serves file reads and writes inside the project.
 */
export class AcpProvider implements Provider {
  readonly kind = "agent" as const;
  readonly id: AcpProviderId;
  label: string;
  /** Live agent processes, one per app thread. */
  private readonly sessions = new Map<string, LiveSession>();

  constructor(
    private readonly config: AcpAgentConfig,
    /** The user's environment variables for the agent. */
    private readonly userEnv: EnvSource = NO_ENV,
  ) {
    this.id = `acp:${config.id}`;
    this.label = config.name;
  }

  private async launch(): Promise<{
    command: string;
    args: string[];
    env?: Record<string, string>;
  } | null> {
    const command = this.config.command.trim();
    if (!command) {
      return null;
    }
    // A bare name such as `gemini` is looked up on PATH (handles npm's .cmd shims): the
    // user's PATH for the agent, when they set one.
    if (!/[\\/]/.test(command)) {
      const env = mergeEnv(process.env, [await this.userEnv()]);
      const launch = resolveCli({ configured: "", name: command, env });
      if (launch) {
        return { ...launch, args: [...launch.args, ...this.config.args] };
      }
      const shim = process.platform === "win32" ? findOnPath([`${command}.cmd`], env) : null;
      if (shim) {
        return { command: "cmd.exe", args: ["/d", "/s", "/c", shim, ...this.config.args] };
      }
      return null;
    }
    const resolved = resolveCli({ configured: command, name: command });
    return resolved ? { ...resolved, args: [...resolved.args, ...this.config.args] } : null;
  }

  async status(): Promise<ProviderStatus> {
    const launch = await this.launch();
    return launch
      ? {
          state: "ready",
          detail: `Command: ${[this.config.command, ...this.config.args].join(" ")}`,
        }
      : { state: "unavailable", detail: `${this.config.command} was not found.` };
  }

  async listModels(): Promise<ModelOption[]> {
    return [{ id: "default", label: "Agent default" }];
  }

  private async open(
    threadId: string,
    cwd: string,
    savedSessionId: string | undefined,
  ): Promise<LiveSession> {
    const existing = this.sessions.get(threadId);
    if (existing && existing.child.exitCode === null && existing.cwd === cwd) {
      return existing;
    }
    existing?.child.kill();
    this.sessions.delete(threadId);

    const launch = await this.launch();
    if (!launch) {
      throw new Error(`${this.config.command} was not found.`);
    }
    const child = spawn(launch.command, launch.args, {
      cwd,
      stdio: ["pipe", "pipe", "pipe"],
      env: mergeEnv(process.env, [await this.userEnv(), launch.env]),
      windowsHide: true,
    });
    await new Promise<void>((resolve, reject) => {
      child.once("spawn", () => resolve());
      child.once("error", reject);
    });
    child.stdin.on("error", () => undefined);

    const live: LiveSession = {
      child,
      connection: undefined as unknown as acp.ClientConnection,
      sessionId: "",
      cwd,
      roots: [cwd],
      context: null,
      summaries: new Map(),
      acceptsImages: false,
      stderr: [],
    };
    child.stderr.on("data", (chunk: Buffer) => {
      live.stderr.push(chunk.toString("utf8"));
      if (live.stderr.length > 40) live.stderr.shift();
    });

    const guard = (path: string, forWrite: boolean) =>
      resolveGuardedPath(path, cwd, live.roots, forWrite).absolute;

    const app = acp
      .client({ name: "flixa-app" })
      .onNotification("session/update", ({ params }) => this.onUpdate(live, params.update))
      .onRequest("session/request_permission", ({ params }) => this.onPermission(live, params))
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
      });

    const stream = acp.ndJsonStream(
      Writable.toWeb(child.stdin) as WritableStream<Uint8Array>,
      Readable.toWeb(child.stdout) as unknown as ReadableStream<Uint8Array>,
    );
    live.connection = app.connect(stream);
    child.once("exit", () => {
      live.connection.close();
      if (this.sessions.get(threadId) === live) {
        this.sessions.delete(threadId);
      }
    });

    try {
      const init = await live.connection.agent.request("initialize", {
        protocolVersion: acp.PROTOCOL_VERSION,
        clientCapabilities: {
          fs: { readTextFile: true, writeTextFile: true },
          terminal: false,
          // The agent tells when it summarizes the conversation.
          session: { compaction: {} },
        },
        clientInfo: { name: "flixa-app", title: "Deni AI Flixa App", version: "0" },
      });
      live.acceptsImages = init.agentCapabilities?.promptCapabilities?.image === true;
      let sessionId: string | null = null;
      if (savedSessionId && init.agentCapabilities?.loadSession) {
        try {
          // The agent replays history as updates; nothing is listening yet, so it is ignored.
          await live.connection.agent.request("session/load", {
            sessionId: savedSessionId,
            cwd,
            mcpServers: [],
          });
          sessionId = savedSessionId;
        } catch {
          sessionId = null;
        }
      }
      if (!sessionId) {
        const created = await live.connection.agent.request("session/new", { cwd, mcpServers: [] });
        sessionId = created.sessionId;
      }
      live.sessionId = sessionId;
    } catch (error) {
      child.kill();
      const tail = live.stderr.join("").trim().split(/\r?\n/).slice(-5).join("\n");
      throw new Error(
        `${this.label} did not start: ${errorMessage(error)}${tail ? `\n${tail}` : ""}`,
        {
          cause: error,
        },
      );
    }
    this.sessions.set(threadId, live);
    return live;
  }

  private onUpdate(live: LiveSession, update: acp.SessionUpdate): void {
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
    live: LiveSession,
    params: acp.RequestPermissionRequest,
  ): Promise<acp.RequestPermissionResponse> {
    const context = live.context;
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
    });
    const allowed = AUTO_ALLOWED[context.thread.approval];
    const autoAllow = allowed === "all" || (call.kind ? allowed.has(call.kind) : false);
    const approved =
      autoAllow ||
      (await context.requestApproval(
        call.toolCallId,
        call.title ?? "The agent asks to run a tool.",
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
    const live = await this.open(thread.id, project.path, context.state.acpSessionId);
    // Folders added to or taken out of the project since the last turn apply from this one.
    live.roots = projectFolders(project);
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
      const tail = live.stderr.join("").trim().split(/\r?\n/).slice(-5).join("\n");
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
  }

  dispose(): void {
    for (const live of this.sessions.values()) {
      live.child.kill();
    }
    this.sessions.clear();
  }
}
