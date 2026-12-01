import {
  hasHooks,
  loadHooks,
  runHooks,
  type CompactTrigger,
  type HookRegistry,
  type SessionStartSource,
} from "./hooks";
import {
  evaluatePermission,
  loadPermissionRules,
  type PermissionDecision,
  type PermissionRules,
} from "./permissions";
import type { SearchScope } from "./scope";

/**
 * The user's permission rules and lifecycle hooks for a workspace, loaded once per turn
 * and shared with sub-agents. Every Flixa client puts them around its tool calls: a deny
 * rule or a `PreToolUse` hook stops a call before the client's own approval, a
 * `PostToolUse` hook adds to a call's output, `UserPromptSubmit` sees each message, and
 * `Stop` runs when a turn ends.
 */
export interface ToolGuards {
  rules: PermissionRules;
  hooks: HookRegistry;
  /** The folder the rules are matched in and the hooks run in. */
  workspaceRoot: string;
  sessionId?: string;
  /**
   * How the session came to be, for its `SessionStart` hooks: a client that took up a
   * saved conversation says `resume`. `startup` when unset.
   */
  sessionSource?: SessionStartSource;
}

const MAX_HOOK_FEEDBACK_CHARS = 4_000;

export function loadToolGuards(
  workspaceRoot: string,
  sessionId?: string,
  scope: SearchScope = {},
): ToolGuards {
  return {
    rules: loadPermissionRules(workspaceRoot, scope),
    hooks: loadHooks(workspaceRoot, scope),
    workspaceRoot,
    sessionId,
  };
}

function parseArguments(argumentsText: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(argumentsText) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

/** What the user's rules say about a tool call: allow, deny, ask, or nothing. */
export function evaluateToolPermission(
  guards: ToolGuards | undefined,
  toolName: string,
  argumentsText: string,
): { decision: PermissionDecision; rule?: string } {
  if (!guards) {
    return { decision: "none" };
  }
  return evaluatePermission(
    guards.rules,
    toolName,
    parseArguments(argumentsText),
    guards.workspaceRoot,
  );
}

/** Why a call is refused when a deny rule matches, otherwise null. Deny wins in every mode. */
export function getPermissionDenial(
  guards: ToolGuards | undefined,
  toolName: string,
  argumentsText: string,
): string | null {
  const result = evaluateToolPermission(guards, toolName, argumentsText);
  return result.decision === "deny"
    ? `Denied by permission rule ${result.rule ?? ""}`.trim()
    : null;
}

/** Runs the `PreToolUse` hooks. The reason when one of them vetoed the call, otherwise null. */
export async function runPreToolUseHooks(
  guards: ToolGuards | undefined,
  toolName: string,
  argumentsText: string,
  signal?: AbortSignal,
): Promise<string | null> {
  if (!guards || !hasHooks(guards.hooks, "PreToolUse")) {
    return null;
  }
  const outcome = await runHooks(
    guards.hooks,
    {
      event: "PreToolUse",
      cwd: guards.workspaceRoot,
      sessionId: guards.sessionId,
      toolName,
      toolInput: parseArguments(argumentsText),
    },
    { signal },
  );
  return outcome.blocked
    ? `Blocked by PreToolUse hook: ${outcome.reason ?? "no reason given"}`
    : null;
}

/**
 * What stops a tool call before a client asks anyone: a deny rule, then a `PreToolUse`
 * hook. Null when neither does. For `AgentLoopOptions.beforeToolCall`.
 */
export async function guardToolCall(
  guards: ToolGuards | undefined,
  toolName: string,
  argumentsText: string,
  signal?: AbortSignal,
): Promise<string | null> {
  return (
    getPermissionDenial(guards, toolName, argumentsText) ??
    (await runPreToolUseHooks(guards, toolName, argumentsText, signal))
  );
}

/** Runs the `PostToolUse` hooks; what they say is added to the tool's output (may be empty). */
export async function runPostToolUseHooks(
  guards: ToolGuards | undefined,
  toolName: string,
  argumentsText: string,
  output: string,
  signal?: AbortSignal,
): Promise<string> {
  if (!guards || !hasHooks(guards.hooks, "PostToolUse")) {
    return "";
  }
  const outcome = await runHooks(
    guards.hooks,
    {
      event: "PostToolUse",
      cwd: guards.workspaceRoot,
      sessionId: guards.sessionId,
      toolName,
      toolInput: parseArguments(argumentsText),
      toolOutput: output,
    },
    { signal },
  );
  const lines = [...outcome.messages];
  if (outcome.blocked) {
    lines.push(`PostToolUse hook reported a problem: ${outcome.reason ?? "no reason given"}`);
  }
  return lines.length > 0
    ? `\n\n[PostToolUse hook feedback]\n${lines.join("\n").slice(0, MAX_HOOK_FEEDBACK_CHARS)}`
    : "";
}

/** Session id -> the guards it started with: the sessions whose `SessionStart` hooks ran. */
const startedSessions = new Map<string, ToolGuards>();

/**
 * Runs the `SessionStart` hooks of a session, once for each session id in this process.
 * What they print is context for the model, which `runUserPromptHooks` puts after the
 * session's first message. Empty without a session id, and for a session that has started.
 */
export async function startAgentSession(
  guards: ToolGuards | undefined,
  signal?: AbortSignal,
): Promise<string> {
  const sessionId = guards?.sessionId;
  if (!guards || !sessionId || startedSessions.has(sessionId)) {
    return "";
  }
  startedSessions.set(sessionId, guards);
  if (!hasHooks(guards.hooks, "SessionStart")) {
    return "";
  }
  const outcome = await runHooks(
    guards.hooks,
    {
      event: "SessionStart",
      cwd: guards.workspaceRoot,
      sessionId,
      source: guards.sessionSource ?? "startup",
    },
    { signal },
  );
  return outcome.messages.join("\n").slice(0, MAX_HOOK_FEEDBACK_CHARS);
}

/**
 * Runs the `SessionEnd` hooks of one started session, or of every one (a client that
 * shuts down). A session that ended starts anew with its next message.
 */
export async function endAgentSessions(
  reason: string,
  options: { sessionId?: string; signal?: AbortSignal } = {},
): Promise<void> {
  const ending = [...startedSessions].filter(
    ([sessionId]) => options.sessionId === undefined || sessionId === options.sessionId,
  );
  for (const [sessionId, guards] of ending) {
    startedSessions.delete(sessionId);
    if (hasHooks(guards.hooks, "SessionEnd")) {
      await runHooks(
        guards.hooks,
        { event: "SessionEnd", cwd: guards.workspaceRoot, sessionId, reason },
        { signal: options.signal },
      ).catch(() => undefined);
    }
  }
}

/**
 * Runs the `PreCompact` hooks before a conversation is summarized. They cannot stop it;
 * what they say is for the user.
 */
export async function runPreCompactHooks(
  guards: ToolGuards | undefined,
  trigger: CompactTrigger,
  customInstructions?: string,
  signal?: AbortSignal,
): Promise<string[]> {
  if (!guards || !hasHooks(guards.hooks, "PreCompact")) {
    return [];
  }
  const outcome = await runHooks(
    guards.hooks,
    {
      event: "PreCompact",
      cwd: guards.workspaceRoot,
      sessionId: guards.sessionId,
      trigger,
      customInstructions,
    },
    { signal },
  );
  return outcome.blocked
    ? [...outcome.messages, `PreCompact hook: ${outcome.reason ?? "no reason given"}`]
    : outcome.messages;
}

/**
 * Runs the `SubagentStop` hooks when a sub-agent has finished, and returns its report for
 * the agent: with a note after it when a hook objected (exit code 2), unchanged otherwise.
 */
export async function runSubagentStopHooks(
  guards: ToolGuards | undefined,
  subagentType: string,
  report: string,
  signal?: AbortSignal,
): Promise<string> {
  if (!guards || !hasHooks(guards.hooks, "SubagentStop")) {
    return report;
  }
  const outcome = await runHooks(
    guards.hooks,
    {
      event: "SubagentStop",
      cwd: guards.workspaceRoot,
      sessionId: guards.sessionId,
      subagentType,
    },
    { signal },
  );
  return outcome.blocked
    ? `${report}\n\n[SubagentStop hook feedback]\n${(outcome.reason ?? "no reason given").slice(0, MAX_HOOK_FEEDBACK_CHARS)}`
    : report;
}

/**
 * Runs the `Notification` hooks: the agent waits for the user (a tool call needs their
 * approval). Not waited for, and never an error: the hooks only tell someone.
 */
export function notifyUser(guards: ToolGuards | undefined, message: string): void {
  if (!guards || !hasHooks(guards.hooks, "Notification")) {
    return;
  }
  void runHooks(guards.hooks, {
    event: "Notification",
    cwd: guards.workspaceRoot,
    sessionId: guards.sessionId,
    message,
  }).catch(() => undefined);
}

/**
 * Runs the `UserPromptSubmit` hooks on a message, after the `SessionStart` hooks when it
 * is the first of its session. `prompt` is what the model gets (the message with the
 * hooks' context after it); `blockedReason` is set when a hook refused it.
 */
export async function runUserPromptHooks(
  prompt: string,
  guards: ToolGuards | undefined,
  signal?: AbortSignal,
  /** What the hooks are told the user typed, when `prompt` is already an expanded form of it. */
  typed: string = prompt,
): Promise<{ prompt: string; blockedReason?: string }> {
  const sessionContext = await startAgentSession(guards, signal);
  if (sessionContext) {
    prompt = `${prompt}\n\n[SessionStart hook context]\n${sessionContext}`;
  }
  if (!guards || !hasHooks(guards.hooks, "UserPromptSubmit")) {
    return { prompt };
  }
  const outcome = await runHooks(
    guards.hooks,
    {
      event: "UserPromptSubmit",
      cwd: guards.workspaceRoot,
      sessionId: guards.sessionId,
      prompt: typed,
    },
    { signal },
  );
  if (outcome.blocked) {
    return {
      prompt,
      blockedReason: `Prompt blocked by hook: ${outcome.reason ?? "no reason given"}`,
    };
  }
  return outcome.messages.length > 0
    ? {
        prompt: `${prompt}\n\n[UserPromptSubmit hook context]\n${outcome.messages
          .join("\n")
          .slice(0, MAX_HOOK_FEEDBACK_CHARS)}`,
      }
    : { prompt };
}

/** Runs the `Stop` hooks after a finished turn; what they say is shown to the user. */
export async function runStopHooks(
  guards: ToolGuards | undefined,
  signal?: AbortSignal,
): Promise<string[]> {
  if (!guards || !hasHooks(guards.hooks, "Stop")) {
    return [];
  }
  const outcome = await runHooks(
    guards.hooks,
    { event: "Stop", cwd: guards.workspaceRoot, sessionId: guards.sessionId },
    { signal },
  );
  return outcome.blocked
    ? [...outcome.messages, `Stop hook: ${outcome.reason ?? "no reason given"}`]
    : outcome.messages;
}
