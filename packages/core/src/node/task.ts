import { runAgentLoop, type AgentEvent, type AgentLoopOptions } from "../agent-loop";
import type { AgentTool } from "../types";
import { getOptionalString, getRequiredString, MAX_READ_CHARS, truncate } from "../util";
import { runSubagentStopHooks, type ToolGuards } from "./guards";
import type { SearchScope } from "./scope";
import {
  findSubagent,
  formatSubagentListForPrompt,
  loadSubagents,
  resolveSubagentTools,
} from "./subagents";

/** What the agent asks of a sub-agent through the `Task` tool. */
export interface SubagentRequest {
  subagentType: string;
  description: string;
  prompt: string;
  /** The id of the `Task` call that asks, when the caller has one. */
  callId?: string;
}

export const TASK_TOOL_NAME = "Task";

/**
 * The tool that hands a self-contained task to a sub-agent. `runSubagent` does the work
 * and returns the sub-agent's report; without one the tool says it is not available.
 */
export function createTaskTool(
  runSubagent?: (request: SubagentRequest, signal?: AbortSignal) => Promise<string>,
): AgentTool {
  return {
    name: TASK_TOOL_NAME,
    description:
      "Delegate a self-contained task to a sub-agent that works in its own fresh context and returns only its final report. Use it for broad searches or investigations that would flood this conversation with tool output. The sub-agent cannot see this conversation, so the prompt must contain everything it needs.",
    parameters: {
      type: "object",
      properties: {
        description: {
          type: "string",
          description: "Short (3-8 words) label for the task.",
        },
        prompt: {
          type: "string",
          description: "Complete, self-contained instructions for the sub-agent.",
        },
        subagent_type: {
          type: "string",
          description:
            "Sub-agent to use, e.g. general-purpose or explore. Defaults to general-purpose.",
        },
      },
      required: ["description", "prompt"],
      additionalProperties: false,
    },
    category: "other",
    title: (input) => `Task ${String(input["description"] ?? "")}`.trim(),
    async execute(input, context) {
      if (!runSubagent) {
        throw new Error("Task is not available in this context.");
      }
      const prompt = getRequiredString(input, "prompt");
      const description = getOptionalString(input, "description") ?? "sub-agent task";
      const subagentType = getOptionalString(input, "subagent_type") ?? "general-purpose";
      const result = await runSubagent(
        { subagentType, description, prompt, callId: context.callId },
        context.signal,
      );
      return {
        ok: true,
        output: JSON.stringify(
          { subagent_type: subagentType, description, result: truncate(result, MAX_READ_CHARS) },
          null,
          2,
        ),
        summary: `Task ${description} finished`,
      };
    },
  };
}

/**
 * What a client sees of a sub-agent's turn through `onEvent`: its tool calls, not its
 * text. A client with `onSubagentEvent` gets all of it there instead.
 */
const SUBAGENT_EVENTS: ReadonlySet<AgentEvent["type"]> = new Set([
  "tool_call_streaming",
  "tool_call_started",
  "safety_review_started",
  "safety_review_finished",
  "approval_requested",
  "tool_execution_started",
  "tool_output",
  "tool_call_finished",
]);

/**
 * Runs a sub-agent as a turn of `runAgentLoop` of its own, with the parent turn's client,
 * model, host, approval mode and guards: a fresh conversation that holds only the task,
 * the tools its definition allows (never `Task`), and its definition's instructions ahead
 * of the parent's. Resolves to its final report, after the `SubagentStop` hooks of `guards`.
 */
export function createSubagentRunner(
  parent: AgentLoopOptions,
  workspaceRoot: string,
  scope: SearchScope = {},
  guards?: ToolGuards,
): (request: SubagentRequest, signal?: AbortSignal) => Promise<string> {
  return async (request, signal) => {
    const definitions = loadSubagents(workspaceRoot, scope);
    const definition = findSubagent(definitions, request.subagentType);
    if (!definition) {
      throw new Error(
        `Unknown subagent type "${request.subagentType}". Available: ${definitions
          .map((candidate) => candidate.name)
          .join(", ")}`,
      );
    }
    const allowed = new Set(
      resolveSubagentTools(
        definition,
        parent.tools.map((tool) => tool.name),
      ),
    );
    const result = await runAgentLoop({
      ...parent,
      instructions: [definition.systemPrompt, parent.instructions].filter(Boolean).join("\n\n"),
      input: [{ role: "user", content: request.prompt }],
      tools: parent.tools.filter((tool) => allowed.has(tool.name)),
      signal: signal ?? parent.signal,
      // Messages sent to the turn are the parent's.
      pendingInput: undefined,
      onEvent: async (event) => {
        if (parent.onSubagentEvent && request.callId) {
          await parent.onSubagentEvent(event, request.callId);
          return;
        }
        if (SUBAGENT_EVENTS.has(event.type)) {
          await parent.onEvent?.(event);
        }
      },
    });
    if (result.stopReason === "cancelled") {
      const error = new Error("Aborted");
      error.name = "AbortError";
      throw error;
    }
    return runSubagentStopHooks(guards, definition.name, result.finalText, signal ?? parent.signal);
  };
}

/**
 * A turn's options with sub-agents: the `Task` tool beside its tools, and the sub-agents
 * there are (built in, and the user's in `.flixa/agents` and `.claude/agents`) named after
 * its instructions. For a client whose turn is one `runAgentLoop`. `guards` (a turn's
 * `features.guards`) are the user's hooks, for `SubagentStop`.
 */
export function withSubagents(
  options: AgentLoopOptions,
  workspaceRoot: string,
  scope: SearchScope = {},
  guards?: ToolGuards,
): AgentLoopOptions {
  return {
    ...options,
    instructions: [
      options.instructions,
      formatSubagentListForPrompt(loadSubagents(workspaceRoot, scope)),
    ]
      .filter(Boolean)
      .join("\n\n"),
    tools: [
      ...options.tools,
      createTaskTool(createSubagentRunner(options, workspaceRoot, scope, guards)),
    ],
  };
}
