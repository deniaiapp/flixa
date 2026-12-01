import type { AgentToolCall, ToolApprovalRequest } from "../agent-loop";
import type { AgentTool, ToolResult } from "../types";
import { getRequiredString, MAX_READ_CHARS, truncate } from "../util";
import {
  evaluateToolPermission,
  guardToolCall,
  loadToolGuards,
  notifyUser,
  runPostToolUseHooks,
  runPreCompactHooks,
  runStopHooks,
  runUserPromptHooks,
  type ToolGuards,
} from "./guards";
import type { SearchScope } from "./scope";
import { formatSkillsForPrompt, loadSkills, readSkill } from "./skills";

/** Loads a skill's full instructions; the system prompt only names the skills there are. */
export const skillTool: AgentTool = {
  name: "Skill",
  description:
    "Load the full instructions of a named skill listed in the system prompt, plus the supporting files it ships with.",
  parameters: {
    type: "object",
    properties: {
      name: {
        type: "string",
        description: "Skill name exactly as listed.",
      },
    },
    required: ["name"],
    additionalProperties: false,
  },
  category: "read",
  async execute(input, context) {
    const name = getRequiredString(input, "name");
    const skill = readSkill(loadSkills(context.host.workspaceRoot), name);
    return {
      ok: true,
      output: truncate(JSON.stringify(skill, null, 2), MAX_READ_CHARS),
      summary: `Skill ${skill.name} loaded`,
    };
  },
};

/**
 * What the user set up for the Flixa agent in a workspace, ready for a turn of
 * `runAgentLoop` in any client: their skills, permission rules and hooks.
 */
export interface AgentFeatures {
  guards: ToolGuards;
  /** What goes into the system prompt after the client's own: the skills there are. */
  promptBlocks: string[];
  /** Tools to offer beside the client's: `Skill`, when there are skills. */
  tools: AgentTool[];
  /**
   * For `AgentLoopOptions.beforeToolCall`: a deny rule or a `PreToolUse` hook stops the
   * call, and an ask rule asks the user even in a mode that would not.
   */
  beforeToolCall(call: AgentToolCall, signal?: AbortSignal): Promise<string | null>;
  /** For `AgentLoopOptions.afterToolCall`: what the `PostToolUse` hooks add to the output. */
  afterToolCall(call: AgentToolCall, result: ToolResult, signal?: AbortSignal): Promise<string>;
  /**
   * For `AgentLoopOptions.requestApproval`: a call an allow rule covers is not asked
   * about, nor one an ask rule already asked about; any other goes to the client.
   */
  requestApproval(request: ToolApprovalRequest): Promise<boolean>;
  /**
   * Runs the `UserPromptSubmit` hooks on a message before a turn. `typed`: what the user
   * typed, when `prompt` is an expanded form of it (a slash command's prompt).
   */
  preparePrompt(
    prompt: string,
    signal?: AbortSignal,
    typed?: string,
  ): Promise<{ prompt: string; blockedReason?: string }>;
  /** Runs the `Stop` hooks after a turn; what they say is for the user. */
  finishTurn(signal?: AbortSignal): Promise<string[]>;
  /**
   * For `AgentLoopOptions.beforeCompact`: runs the `PreCompact` hooks before the agent
   * summarizes a conversation that filled its context.
   */
  beforeCompact(signal?: AbortSignal): Promise<void>;
}

export interface AgentFeatureOptions {
  /**
   * The conversation's id. With one, the `SessionStart` hooks run with its first message
   * in this process (`endAgentSessions` runs `SessionEnd` for the sessions that started).
   */
  sessionId?: string;
  /** The conversation was saved and is taken up again: its `SessionStart` source is `resume`. */
  resumed?: boolean;
  scope?: SearchScope;
  /** How the client asks the user about a tool call. Missing means such a call is refused. */
  requestApproval?: (request: ToolApprovalRequest) => Promise<boolean>;
}

/** Load a workspace's skills, permission rules and hooks for one turn. */
export function loadAgentFeatures(
  workspaceRoot: string,
  options: AgentFeatureOptions = {},
): AgentFeatures {
  const guards = loadToolGuards(workspaceRoot, options.sessionId, options.scope);
  if (options.resumed) {
    guards.sessionSource = "resume";
  }
  const skills = formatSkillsForPrompt(loadSkills(workspaceRoot, options.scope));
  const askClient = options.requestApproval ?? (async () => false);
  /** Ask the user, and tell their `Notification` hooks that the agent waits for them. */
  const ask = (request: ToolApprovalRequest): Promise<boolean> => {
    notifyUser(guards, approvalNotification(request.call.title));
    return askClient(request);
  };
  /** Calls the user has answered for because an ask rule matched them. */
  const answered = new Set<string>();

  return {
    guards,
    promptBlocks: skills ? [skills] : [],
    tools: skills ? [skillTool] : [],

    async beforeToolCall(call, signal) {
      const stopped = await guardToolCall(guards, call.name, call.argumentsText, signal);
      if (stopped) {
        return stopped;
      }
      const rule = evaluateToolPermission(guards, call.name, call.argumentsText);
      if (rule.decision === "ask") {
        const approved = await ask({
          call,
          reason: `Your permission rule ${rule.rule ?? ""} asks before this.`.replace("  ", " "),
        });
        if (!approved) {
          return "Permission denied by user.";
        }
        answered.add(call.callId);
      }
      return null;
    },

    afterToolCall: (call, result, signal) =>
      runPostToolUseHooks(guards, call.name, call.argumentsText, result.output, signal),

    async requestApproval(request) {
      const { call } = request;
      if (
        answered.has(call.callId) ||
        evaluateToolPermission(guards, call.name, call.argumentsText).decision === "allow"
      ) {
        return true;
      }
      return ask(request);
    },

    preparePrompt: (prompt, signal, typed) => runUserPromptHooks(prompt, guards, signal, typed),
    finishTurn: (signal) => runStopHooks(guards, signal),
    async beforeCompact(signal) {
      await runPreCompactHooks(guards, "auto", undefined, signal);
    },
  };
}

/** What a `Notification` hook is told when a tool call waits for the user's approval. */
export function approvalNotification(title: string): string {
  return `Flixa needs your approval: ${title}`;
}
