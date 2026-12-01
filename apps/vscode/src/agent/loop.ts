import {
  CORE_TOOLS,
  createAskUserQuestionTool,
  createWebSearchTool,
  runAgentLoop,
  type AgentEvent,
  type AgentLoopResult,
  type ApprovalMode,
  type ResponsesClientConfig,
  type SafetyReviewResult,
  type ToolApprovalRequest,
} from '@deniai/flixa-core';
import { getFlixaClientHeaders } from '../api/flixaClientHeaders';
import { getCompactTokenThreshold } from '../llm/compact';
import { loadAgentFeatures, withMcpServers, withSubagents } from '@deniai/flixa-core/node';
import { buildAgentSystemPrompt, latestUserText, withLatestUserText } from './systemPrompt';
import { getApiKey, getModel, getReasoningEffort } from '../llm/provider';
import { askUserInEditor } from './askUser';
import { createVscodeToolHost } from './host';

export interface ExtensionAgentTurnOptions {
  /** Responses input for the conversation so far, ending with the new user message. */
  input: unknown[];
  workspaceRoot: string;
  /** The chat's id: the user's SessionStart hooks run with its first message. */
  sessionId?: string;
  approvalMode: ApprovalMode;
  signal: AbortSignal;
  onEvent: (event: AgentEvent) => void | Promise<void>;
  requestApproval: (request: ToolApprovalRequest) => Promise<boolean>;
  reviewToolCall: (request: ToolApprovalRequest) => Promise<SafetyReviewResult>;
  /**
   * Messages the user sent while the turn runs; asked after each step. What it returns
   * joins the conversation, and a turn that was about to end goes on with it.
   */
  pendingInput?: () => string[];
  /** Lines for the user that are not the model's: what the user's Stop hooks said. */
  onNotices?: (lines: string[]) => void;
}

export function getAgentResponsesClient(): ResponsesClientConfig {
  return { apiKey: getApiKey(), headers: getFlixaClientHeaders() };
}

/** One agent-mode turn on the shared core loop with the extension's VS Code tool host. */
export async function runExtensionAgentTurn(
  options: ExtensionAgentTurnOptions,
): Promise<AgentLoopResult> {
  // What the user set up for the agent in this workspace, as in every Flixa client:
  // skills, permission rules, hooks, and MCP servers.
  const features = await withMcpServers(
    loadAgentFeatures(options.workspaceRoot, {
      sessionId: options.sessionId,
      // A chat that already has messages is one taken up again.
      resumed: options.input.length > 1,
      requestApproval: options.requestApproval,
    }),
    options.workspaceRoot,
    { signal: options.signal },
  );
  // A UserPromptSubmit hook may refuse the message, or add context that goes with it.
  let input: readonly unknown[] = options.input;
  const typed = latestUserText(options.input);
  if (typed !== undefined) {
    const prepared = await features.preparePrompt(typed, options.signal);
    if (prepared.blockedReason) {
      throw new Error(prepared.blockedReason);
    }
    // What a hook adds goes to the model with the message.
    input = withLatestUserText(options.input, prepared.prompt);
  }
  // With sub-agents: the Task tool, and the built-in and the user's own definitions.
  const result = await runAgentLoop(
    withSubagents(
      {
        client: getAgentResponsesClient(),
        model: getModel(),
        instructions: [
          await buildAgentSystemPrompt(options.workspaceRoot, options.input),
          ...features.promptBlocks,
        ].join('\n\n'),
        input,
        tools: [
          ...CORE_TOOLS,
          ...features.tools,
          createWebSearchTool(getAgentResponsesClient()),
          createAskUserQuestionTool((questions, call) => askUserInEditor(questions, call.signal)),
        ],
        host: createVscodeToolHost({
          workspaceRoot: options.workspaceRoot,
          getApprovalMode: () => options.approvalMode,
        }),
        approval: options.approvalMode,
        beforeToolCall: features.beforeToolCall,
        afterToolCall: features.afterToolCall,
        requestApproval: features.requestApproval,
        reviewToolCall: options.reviewToolCall,
        reasoningEffort: getReasoningEffort(),
        signal: options.signal,
        maxSteps: Number.POSITIVE_INFINITY,
        compaction: { thresholdTokens: getCompactTokenThreshold() },
        beforeCompact: features.beforeCompact,
        pendingInput: options.pendingInput
          ? () => (options.pendingInput?.() ?? []).map((content) => ({ role: 'user', content }))
          : undefined,
        onEvent: options.onEvent,
      },
      options.workspaceRoot,
      undefined,
      features.guards,
    ),
  );
  if (result.stopReason === 'completed') {
    const notices = await features.finishTurn(options.signal);
    if (notices.length > 0) {
      options.onNotices?.(notices);
    }
  }
  return result;
}
