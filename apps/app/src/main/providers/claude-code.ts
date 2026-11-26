import { existsSync } from "node:fs";
import { delimiter, join } from "node:path";
import type { PermissionMode, SDKMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import type { ApprovalLevel, ModelOption, ProviderStatus } from "../../shared/types";
import { errorMessage, type Provider, type RunContext, type RunOutcome } from "./types";

/**
 * Environment that turns off Claude Code's own telemetry, error reporting, and other
 * non-essential traffic for the sessions this app starts.
 */
export const CLAUDE_CODE_PRIVACY_ENV: Readonly<Record<string, string>> = {
  DISABLE_TELEMETRY: "1",
  DISABLE_ERROR_REPORTING: "1",
  DISABLE_BUG_COMMAND: "1",
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
};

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

const MODELS: ModelOption[] = [
  { id: "default", label: "Default (Claude Code settings)" },
  { id: "opus", label: "Opus" },
  { id: "sonnet", label: "Sonnet" },
  { id: "haiku", label: "Haiku" },
].map((model) => ({ ...model, efforts: [...EFFORTS] }));

/** The parts of Claude Code's settings that decide the effort of a session. */
export interface ClaudeEffortSettings {
  model?: string;
  effortLevel?: string;
  maxEffortLevel?: string;
  modelSettings?: Record<string, { effortLevel?: string; maxEffortLevel?: string } | undefined>;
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

/** The `claude` executable on PATH. `.cmd` shims cannot be spawned directly, so skip them. */
export function findClaudeOnPath(env: NodeJS.ProcessEnv = process.env): string | null {
  const names = process.platform === "win32" ? ["claude.exe"] : ["claude"];
  for (const dir of (env["PATH"] ?? env["Path"] ?? "").split(delimiter)) {
    if (!dir) {
      continue;
    }
    for (const name of names) {
      const candidate = join(dir, name);
      if (existsSync(candidate)) {
        return candidate;
      }
    }
  }
  return null;
}

/**
 * Drives the Claude Code agent through the Claude Agent SDK. Claude Code runs its own
 * tools and uses its own sign-in (Claude subscription or API key from `claude /login`);
 * this app only shows the transcript and answers permission prompts.
 */
export class ClaudeCodeProvider implements Provider {
  readonly id = "claude-code" as const;
  readonly label = "Claude Code";
  readonly kind = "agent" as const;
  /** Model id -> the effort a session reported when this app set none. Kept for the app's run. */
  private readonly observedEffort = new Map<string, Effort>();

  constructor(private readonly configuredPath: () => Promise<string>) {}

  private async executable(): Promise<string | undefined> {
    const configured = (await this.configuredPath()).trim();
    if (configured) {
      return configured;
    }
    return findClaudeOnPath() ?? undefined;
  }

  async status(): Promise<ProviderStatus> {
    const configured = (await this.configuredPath()).trim();
    if (configured && !existsSync(configured)) {
      return { state: "unavailable", detail: `Claude Code was not found at ${configured}.` };
    }
    const path = await this.executable();
    return {
      state: "ready",
      detail: `${path ? `Using ${path}.` : "Using the Claude Code bundled with the Agent SDK."} If you have not signed in, run "claude" in a terminal and use /login.`,
    };
  }

  /**
   * The default effort shown for a model: what Claude Code's settings say (user settings,
   * plus the project's when one is in view), else what the last session without an
   * effort of ours reported for that model.
   */
  async listModels(context?: { projectPath?: string }): Promise<ModelOption[]> {
    const settings = await this.effortSettings(context?.projectPath);
    return MODELS.map((model) => ({
      ...model,
      defaultEffort:
        resolveConfiguredEffort(settings, model.id) ?? this.observedEffort.get(model.id),
    }));
  }

  /** Read with the SDK's own settings merge; no Claude Code process is started. */
  private async effortSettings(projectPath: string | undefined): Promise<ClaudeEffortSettings> {
    try {
      const { resolveSettings } = await import("@anthropic-ai/claude-agent-sdk");
      const resolved = await resolveSettings({
        ...(projectPath ? { cwd: projectPath } : {}),
        settingSources: projectPath ? ["user", "project", "local"] : ["user"],
      });
      return resolved.effective;
    } catch {
      return {};
    }
  }

  async run(context: RunContext): Promise<RunOutcome> {
    const { query } = await import("@anthropic-ai/claude-agent-sdk");
    const { thread, project, signal } = context;
    const abortController = new AbortController();
    const abort = () => abortController.abort();
    signal.addEventListener("abort", abort, { once: true });

    const permissionMode = PERMISSION_MODES[thread.approval];
    let sessionId = context.state.claudeSessionId;
    const streamed = new Set<string>();
    const deniedCalls = new Set<string>();
    let currentMessageId: string | null = null;
    let failure: string | null = null;
    const stderr: string[] = [];

    try {
      const pathToClaudeCodeExecutable = await this.executable();
      const session = query({
        prompt: context.images.length === 0 ? context.prompt : imagePrompt(context),
        options: {
          cwd: project.path,
          resume: sessionId,
          model: thread.model === "default" ? undefined : thread.model,
          ...(isEffort(thread.effort) ? { effort: thread.effort } : {}),
          permissionMode,
          allowDangerouslySkipPermissions: permissionMode === "bypassPermissions",
          includePartialMessages: true,
          abortController,
          ...(pathToClaudeCodeExecutable ? { pathToClaudeCodeExecutable } : {}),
          settingSources: ["user", "project", "local"],
          systemPrompt: { type: "preset", preset: "claude_code" },
          // Questions need their own UI; until then Claude asks in plain text.
          disallowedTools: ["AskUserQuestion"],
          env: {
            ...process.env,
            ...CLAUDE_CODE_PRIVACY_ENV,
            CLAUDE_AGENT_SDK_CLIENT_APP: "flixa-app",
          },
          stderr: (data) => {
            stderr.push(data);
            if (stderr.length > 50) {
              stderr.shift();
            }
          },
          canUseTool: async (toolName, input, options) => {
            context.emit({
              type: "tool_started",
              callId: options.toolUseID,
              name: toolName,
              title: describeClaudeTool(toolName, input),
            });
            const note =
              options.title ?? options.decisionReason ?? `${toolName} needs your approval.`;
            const approved = await context.requestApproval(options.toolUseID, note);
            if (!approved) {
              deniedCalls.add(options.toolUseID);
            }
            return approved
              ? { behavior: "allow", updatedInput: input }
              : { behavior: "deny", message: "The user denied this tool call." };
          },
        },
      });

      for await (const message of session) {
        if ("session_id" in message && typeof message.session_id === "string") {
          sessionId = message.session_id;
        }
        // With no effort of ours, the session reports the one Claude Code chose itself.
        if (
          message.type === "system" &&
          message.subtype === "init" &&
          !isEffort(thread.effort) &&
          isEffort(message.effort ?? undefined)
        ) {
          this.observedEffort.set(thread.model, message.effort as Effort);
        }
        const handled = handleMessage(
          message,
          context,
          { streamed, deniedCalls },
          currentMessageId,
        );
        currentMessageId = handled.currentMessageId;
        if (handled.failure) {
          failure = handled.failure;
        }
      }
    } catch (error) {
      if (!signal.aborted) {
        const detail = stderr.join("").trim().split(/\r?\n/).slice(-5).join("\n");
        throw new Error(detail ? `${errorMessage(error)}\n${detail}` : errorMessage(error), {
          cause: error,
        });
      }
    } finally {
      signal.removeEventListener("abort", abort);
    }

    const state = { ...context.state, claudeSessionId: sessionId };
    if (signal.aborted) {
      return { state, status: "cancelled" };
    }
    if (failure) {
      throw new Error(failure);
    }
    return { state, status: "completed" };
  }
}

interface HandledMessage {
  currentMessageId: string | null;
  failure?: string;
}

function handleMessage(
  message: SDKMessage,
  context: RunContext,
  seen: { streamed: Set<string>; deniedCalls: ReadonlySet<string> },
  currentMessageId: string | null,
): HandledMessage {
  const { streamed, deniedCalls } = seen;
  switch (message.type) {
    case "stream_event": {
      // Subagent output stays inside its Task tool call.
      if (message.parent_tool_use_id) {
        return { currentMessageId };
      }
      const event = message.event;
      if (event.type === "message_start") {
        return { currentMessageId: event.message.id };
      }
      if (event.type === "content_block_delta") {
        if (event.delta.type === "text_delta") {
          context.emit({ type: "text_delta", delta: event.delta.text });
        } else if (event.delta.type === "thinking_delta") {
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
      if (message.parent_tool_use_id) {
        return { currentMessageId };
      }
      const alreadyStreamed = streamed.has(message.message.id);
      for (const block of message.message.content) {
        if (block.type === "text" && !alreadyStreamed) {
          context.emit({ type: "text_delta", delta: block.text });
        } else if (block.type === "thinking" && !alreadyStreamed) {
          context.emit({ type: "reasoning_delta", delta: block.thinking });
        } else if (block.type === "tool_use") {
          const input = isRecord(block.input) ? block.input : {};
          context.emit({
            type: "tool_started",
            callId: block.id,
            name: block.name,
            title: describeClaudeTool(block.name, input),
          });
        }
      }
      if (message.error) {
        return { currentMessageId, failure: `Claude Code error: ${message.error}` };
      }
      return { currentMessageId };
    }
    case "user": {
      if (message.parent_tool_use_id) {
        return { currentMessageId };
      }
      const content = message.message.content;
      if (!Array.isArray(content)) {
        return { currentMessageId };
      }
      for (const block of content) {
        if (block.type === "tool_result") {
          const output = toolResultText(block.content);
          const denied = deniedCalls.has(block.tool_use_id);
          context.emit({
            type: "tool_finished",
            callId: block.tool_use_id,
            status: denied ? "denied" : block.is_error ? "failed" : "done",
            output,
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

/** The message as one streamed user turn with image blocks; a plain string cannot carry them. */
async function* imagePrompt(context: RunContext): AsyncGenerator<SDKUserMessage> {
  yield {
    type: "user",
    parent_tool_use_id: null,
    message: {
      role: "user",
      content: [
        ...(context.prompt ? [{ type: "text" as const, text: context.prompt }] : []),
        ...context.images.map((image) => ({
          type: "image" as const,
          source: {
            type: "base64" as const,
            media_type: image.mediaType as "image/png" | "image/jpeg" | "image/gif" | "image/webp",
            data: image.base64,
          },
        })),
      ],
    },
  } as SDKUserMessage;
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
