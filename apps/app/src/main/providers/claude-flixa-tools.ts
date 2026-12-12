import { approvalKey } from "./approval-key";
import { randomUUID } from "node:crypto";
import type { McpSdkServerConfigWithInstance } from "@anthropic-ai/claude-agent-sdk";
import {
  createDeniedToolResult,
  needsApproval,
  runTool,
  summarizeToolCall,
  type AgentTool,
  type ApprovalMode,
  type ToolHost,
} from "@deniai/flixa-core";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import type { RunEvent } from "../../shared/types";
import { toolInputText } from "./tool-input";

/**
 * Flixa's tools for a Claude Code session ("Flixa's tools and rules" in Settings): Claude
 * Code keeps its sign-in, its models and its loop, and gets these instead of its own tools,
 * through an MCP server that lives in this process.
 */
export const FLIXA_MCP_SERVER = "flixa";

/** How Claude Code names a tool of that server: `mcp__flixa__Read`. */
export const FLIXA_TOOL_PREFIX = `mcp__${FLIXA_MCP_SERVER}__`;

/** A tool's own name, for the transcript: `Read` for `mcp__flixa__Read`. */
export function flixaToolName(name: string): string {
  return name.startsWith(FLIXA_TOOL_PREFIX) ? name.slice(FLIXA_TOOL_PREFIX.length) : name;
}

/** Where Claude Code puts the id of the tool call an MCP request belongs to. */
const TOOL_USE_ID_META = "claudecode/toolUseId";

/** The part of a run a tool call needs: its events, its approvals, and its stop. */
export interface FlixaToolTurn {
  signal: AbortSignal;
  emit(event: RunEvent): void;
  requestApproval(callId: string, note: string, key?: string | null): Promise<boolean>;
  /** The call was refused, by the rules or by the user: the transcript says denied, not failed. */
  denied(callId: string): void;
}

export interface FlixaToolDeps {
  tools: readonly AgentTool[];
  host: ToolHost;
  mode: ApprovalMode;
  /** The run that shows what the session does now; null when the session is closed. */
  turn(): Promise<FlixaToolTurn | null>;
}

/**
 * Run one tool call under Flixa's approval rules, as the API-key providers do: blocked
 * commands never run, and what the mode does not allow outright asks the user (there is no
 * AI reviewer here). This is the only place these tools run, so the rules cannot be
 * skipped by a permission setting of Claude Code's.
 */
export async function callFlixaTool(
  name: string,
  input: Record<string, unknown>,
  callId: string,
  deps: FlixaToolDeps,
): Promise<{ text: string; isError: boolean }> {
  const tool = deps.tools.find((candidate) => candidate.name === name);
  const summary = summarizeToolCall(name, JSON.stringify(input));
  const turn = await deps.turn();
  const refuse = (reason: string) => {
    turn?.denied(callId);
    return { text: createDeniedToolResult(name, summary, reason).output, isError: true };
  };
  if (!turn) {
    return refuse("The session was closed.");
  }
  if (!tool) {
    return refuse(`Unknown tool ${name}.`);
  }
  const full = toolInputText(name, input);
  turn.emit({
    type: "tool_started",
    callId,
    name,
    title: tool.title?.(input) ?? summary,
    ...(full === undefined ? {} : { input: full }),
  });

  const decision = needsApproval(tool, input, deps.mode);
  if (decision.action === "deny") {
    return refuse(decision.reason);
  }
  if (decision.action === "ask" || decision.action === "review") {
    const reason = typeof input["reason"] === "string" ? input["reason"] : undefined;
    if (
      !(await turn.requestApproval(callId, reason ?? decision.reason, approvalKey(name, input)))
    ) {
      return refuse("The user denied this tool call.");
    }
  }
  const result = await runTool(
    tool,
    input,
    {
      host: deps.host,
      signal: turn.signal,
      onOutput: (output) => turn.emit({ type: "tool_output", callId, output }),
    },
    summary,
  );
  return { text: result.output, isError: !result.ok };
}

/** The `mcpServers` entry that gives a Claude Code session Flixa's tools. */
export function createFlixaToolServer(deps: FlixaToolDeps): McpSdkServerConfigWithInstance {
  const server = new Server(
    { name: FLIXA_MCP_SERVER, version: "1.0.0" },
    { capabilities: { tools: {} } },
  );
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: deps.tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.parameters as { type: "object" },
      // They are the session's only tools: never held back behind a tool search.
      _meta: { "anthropic/alwaysLoad": true },
    })),
  }));
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const meta = request.params._meta as Record<string, unknown> | undefined;
    const fromClaude = meta?.[TOOL_USE_ID_META];
    // An older Claude Code names no call: the tool still runs, on a row of its own.
    const callId = typeof fromClaude === "string" ? fromClaude : randomUUID();
    const result = await callFlixaTool(
      request.params.name,
      request.params.arguments ?? {},
      callId,
      deps,
    );
    return { content: [{ type: "text" as const, text: result.text }], isError: result.isError };
  });
  return {
    type: "sdk",
    name: FLIXA_MCP_SERVER,
    // The Agent SDK only connects the server to its transport, which the protocol-level
    // server does like the high-level one its types name. This one takes JSON Schema as it is.
    instance: server as unknown as McpSdkServerConfigWithInstance["instance"],
  };
}
