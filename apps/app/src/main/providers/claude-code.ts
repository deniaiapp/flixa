import { existsSync } from "node:fs";
import { delimiter, join } from "node:path";
import type {
  ModelInfo,
  PermissionMode,
  SDKMessage,
  SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import { completeStringArguments } from "@deniai/flixa-core";
import type { ApprovalLevel, ModelOption, ProviderStatus } from "../../shared/types";
import { cleanTitle, TITLE_INSTRUCTIONS, titleRequest } from "../titles";
import {
  errorMessage,
  type Provider,
  type RunContext,
  type RunOutcome,
  type TitleRequest,
} from "./types";

/** Claude Code's alias for its light model, which writes thread titles. */
const LIGHT_MODEL = "haiku";

/**
 * Environment that turns off Claude Code's own telemetry, error reporting, and other
 * non-essential traffic for the sessions this app starts. This is the default; see
 * `claudeCodeEnv` for what the user's opt-in changes.
 */
export const CLAUDE_CODE_PRIVACY_ENV: Readonly<Record<string, string>> = {
  DISABLE_TELEMETRY: "1",
  DISABLE_ERROR_REPORTING: "1",
  DISABLE_BUG_COMMAND: "1",
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
};

/** The switches the "Allow Claude Code telemetry" setting leaves out. Error reporting stays off. */
const TELEMETRY_SWITCHES = ["DISABLE_TELEMETRY", "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC"];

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

  /** Claude Code's model list, once read, and the read in progress. */
  private models: { options: ModelOption[]; readAt: number; telemetry: boolean } | null = null;
  private modelsRead: Promise<ModelOption[]> | null = null;

  constructor(
    private readonly configuredPath: () => Promise<string>,
    /** The user's opt-in to Claude Code's own telemetry. */
    private readonly allowTelemetry: () => Promise<boolean> = async () => false,
  ) {}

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
   * effort of ours reported for that model, else the app's starting effort. Every model
   * with effort levels so has a level to show, never an unnamed "model default".
   */
  async listModels(context?: { projectPath?: string }): Promise<ModelOption[]> {
    const settings = await this.effortSettings(context?.projectPath);
    return (await this.modelOptions()).map((model) => ({
      ...model,
      defaultEffort:
        resolveConfiguredEffort(settings, model.id) ??
        this.observedEffort.get(model.id) ??
        startingEffort(model.efforts),
    }));
  }

  /**
   * The models Claude Code offers this account. The first read waits for Claude Code;
   * later ones answer from memory and refresh in the background once the list is old.
   */
  private async modelOptions(): Promise<ModelOption[]> {
    // Claude Code lists more models with its telemetry allowed, so the setting starts a new list.
    if (this.models && this.models.telemetry !== (await this.allowTelemetry())) {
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

  /** Ask a Claude Code process for its models. It gets no prompt, so no tokens are spent. */
  private readModels(): Promise<ModelOption[]> {
    this.modelsRead ??= (async () => {
      try {
        const { query } = await import("@anthropic-ai/claude-agent-sdk");
        const pathToClaudeCodeExecutable = await this.executable();
        const telemetry = await this.allowTelemetry();
        const session = query({
          prompt: noPrompt(),
          options: {
            ...(pathToClaudeCodeExecutable ? { pathToClaudeCodeExecutable } : {}),
            settingSources: ["user"],
            env: claudeCodeEnv(telemetry),
          },
        });
        try {
          const options = claudeModelOptions(await session.supportedModels());
          if (options.length === 0) {
            return this.models?.options ?? FALLBACK_MODELS;
          }
          this.models = { options, readAt: Date.now(), telemetry };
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
      const resolved = await resolveSettings({
        ...(projectPath ? { cwd: projectPath } : {}),
        settingSources: projectPath ? ["user", "project", "local"] : ["user"],
      });
      return resolved.effective;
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
          ...(pathToClaudeCodeExecutable ? { pathToClaudeCodeExecutable } : {}),
          // The user's settings carry how Claude Code signs in; project ones add nothing here.
          settingSources: ["user"],
          env: claudeCodeEnv(await this.allowTelemetry()),
        },
      });
      let title: string | null = null;
      for await (const message of session) {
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
    const writing: WritingCalls = new Map();
    let currentMessageId: string | null = null;
    let failure: string | null = null;
    const stderr: string[] = [];

    try {
      const pathToClaudeCodeExecutable = await this.executable();
      const session = query({
        prompt: context.images.length === 0 ? context.prompt : imagePrompt(context),
        options: {
          cwd: project.path,
          additionalDirectories: project.extraPaths,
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
          env: claudeCodeEnv(await this.allowTelemetry()),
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

      const read = async () => {
        for await (const message of session) {
          // Claude Code takes seconds to wind down; nothing it still sends is shown.
          if (signal.aborted) {
            return;
          }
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
            { streamed, deniedCalls, writing },
            currentMessageId,
          );
          currentMessageId = handled.currentMessageId;
          if (handled.failure) {
            failure = handled.failure;
          }
        }
      };
      // A stop ends the run at once. Claude Code is told to stop too, and the rest of its
      // session is read to the end in the background.
      const reading = read();
      const stopped = new Promise<void>((resolve) => {
        signal.addEventListener("abort", () => resolve(), { once: true });
      });
      await Promise.race([reading, stopped]);
      if (signal.aborted) {
        void reading.catch(() => undefined);
        try {
          session.close();
        } catch {
          // Already gone.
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

/** Tool calls the model is writing, by content block index: the input so far and its title. */
type WritingCalls = Map<number, { id: string; name: string; json: string; title: string }>;

/** How much of a call's input is read for its title while it is being written. */
const WRITING_TITLE_LIMIT = 2_000;

export function handleMessage(
  message: SDKMessage,
  context: RunContext,
  seen: { streamed: Set<string>; deniedCalls: ReadonlySet<string>; writing: WritingCalls },
  currentMessageId: string | null,
): HandledMessage {
  const { streamed, deniedCalls, writing } = seen;
  switch (message.type) {
    case "stream_event": {
      // Subagent output stays inside its Task tool call.
      if (message.parent_tool_use_id) {
        return { currentMessageId };
      }
      const event = message.event;
      if (event.type === "message_start") {
        writing.clear();
        return { currentMessageId: event.message.id };
      }
      // The model has begun to write a tool call; its input follows piece by piece.
      if (event.type === "content_block_start" && event.content_block.type === "tool_use") {
        const { id, name } = event.content_block;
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
      if (message.parent_tool_use_id) {
        return { currentMessageId };
      }
      const alreadyStreamed = streamed.has(message.message.id);
      for (const block of message.message.content) {
        if (block.type === "text" && !alreadyStreamed) {
          if (block.text) {
            context.emit({ type: "text_delta", delta: block.text });
          }
        } else if (block.type === "thinking" && !alreadyStreamed) {
          if (block.thinking) {
            context.emit({ type: "reasoning_delta", delta: block.thinking });
          }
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

/** A prompt stream that never sends anything: the session starts and waits. */
function noPrompt(): AsyncIterable<SDKUserMessage> {
  return {
    [Symbol.asyncIterator]: () => ({
      next: () => new Promise<IteratorResult<SDKUserMessage>>(() => undefined),
    }),
  };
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
