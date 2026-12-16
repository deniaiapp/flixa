import * as acp from '@agentclientprotocol/sdk/unstable';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  describeDeviceAuthKeyProblem,
  initiateDeviceAuth,
  waitForDeviceAuth,
} from '@deniai/flixa-api-client';
import {
  compactOnRequest,
  CORE_TOOLS,
  createResponsesSummarizer,
  estimateTokens,
  formatApprovalMode,
  migrateLegacyResponseItems,
  parseApprovalMode,
  reviewCommandSafety,
  runAgentLoop,
  type AgentEvent,
  type AgentToolCall,
  type ResponseUsage,
  type ToolApprovalRequest,
  type ToolCategory,
  type ToolResult,
  resolveAgentCommand,
  createAskUserQuestionTool,
  createWebSearchTool,
  type UserQuestion,
  contextReport,
  responsesContextParts,
  toFunctionToolDefinition,
  listAgentCommands,
} from '@deniai/flixa-core';
import {
  buildProjectContext,
  bundledSandboxHelper,
  createCommandSandbox,
  createNodeToolHost,
  loadAgentFeatures,
  loadCustomCommands,
  loadToolGuards,
  runMcpCommand,
  runMemoryCommand,
  runPreCompactHooks,
  runStopHooks,
  runUserPromptHooks,
  saveMemoryShortcut,
  withMcpServers,
  withSubagents,
  type McpOptions,
  type SearchScope,
} from '@deniai/flixa-core/node';
import {
  FlixaApiError,
  getClientHeaders,
  getResponsesClient,
  listModels,
  type ModelDefinition,
} from './api.js';
import {
  DEFAULT_MODEL,
  DEFAULT_REASONING_EFFORT,
  FLIXA_VERSION,
  getApiKey,
  getConfig,
  openUrl,
  setApiKey,
  type ApprovalMode,
  type ReasoningEffort,
} from './config.js';
import { getWorkspaceContext } from './workspaceContext.js';
import { SessionStore, type PersistedSession } from './sessionStore.js';
import {
  getAvailableReasoningEfforts,
  getReasoningEffortLabel,
  isReasoningEffort,
  type ModelReasoningEfforts,
} from './reasoning.js';
import { AGENT_SYSTEM_PROMPT, CHAT_SYSTEM_PROMPT, SLASH_HELP } from './prompts.js';

/** The commands this agent answers itself; a prompt template cannot take their names. */
/** The sandbox helper the build put beside the bundle in `dist` (Windows); none from the sources. */
const BUNDLED_SANDBOX_HELPER = bundledSandboxHelper(fileURLToPath(new URL('.', import.meta.url)));

const OWN_SLASH_COMMANDS = [
  'help',
  'clear',
  'new',
  'stop',
  'agent',
  'chat',
  'model',
  'approval',
  'compact',
];

/** What this agent's own commands do, for the editor's command menu. */
const OWN_COMMAND_DESCRIPTIONS: Readonly<Record<string, { description: string; hint?: string }>> = {
  help: { description: 'Show available slash commands' },
  clear: { description: 'Clear the current context' },
  new: { description: 'Clear the current context' },
  stop: { description: 'Stop the running agent' },
  agent: { description: 'Switch to agent mode' },
  chat: { description: 'Switch to chat mode' },
  model: { description: 'Show or set the model', hint: 'model id' },
  approval: { description: 'Show or set approval mode', hint: 'auto | safe | manual | all' },
  compact: { description: 'Compact the current context window', hint: 'what to keep' },
};

/**
 * The slash commands of a session, as the editor lists them: this agent's own, then the
 * Flixa agent's (`/context`, `/memory`, `/init`, `/review`, and the user's own for the
 * folder).
 */
export function availableCommands(cwd: string, scope?: SearchScope): acp.AvailableCommand[] {
  const own = OWN_SLASH_COMMANDS.map((name) => ({
    name,
    description: OWN_COMMAND_DESCRIPTIONS[name]?.description ?? name,
    hint: OWN_COMMAND_DESCRIPTIONS[name]?.hint,
  }));
  const agent = listAgentCommands(
    loadCustomCommands(cwd, { ...scope, reserved: OWN_SLASH_COMMANDS }),
    { compacts: false },
  ).map((command) => ({
    name: command.name,
    description: command.description,
    hint: command.argumentHint,
  }));
  return [...own, ...agent].map(({ name, description, hint }) => ({
    name,
    description,
    ...(hint ? { input: { hint } } : {}),
  }));
}

interface SessionState {
  cwd: string;
  additionalDirectories: string[];
  /** The MCP servers the editor handed over with the session; not saved with it. */
  mcpServers: ClientMcpServers;
  input: unknown[];
  model: string;
  reasoningEffort?: ReasoningEffort;
  approvalMode: ApprovalMode;
  modeId: 'agent' | 'chat';
  pendingPrompt?: AbortController;
  /** The message of the turn in progress, as sent to the model. */
  latestPrompt?: string;
  promptCount: number;
  history: acp.SessionNotification[];
}

export class FlixaAgent {
  private readonly sessions = new Map<string, SessionState>();
  private readonly modelCache = new Map<string, ModelDefinition[]>();
  private readonly sessionStore: SessionStore;

  constructor(sessionStore: SessionStore = new SessionStore()) {
    this.sessionStore = sessionStore;
  }

  async initialize(_params: acp.InitializeRequest): Promise<acp.InitializeResponse> {
    return {
      protocolVersion: acp.PROTOCOL_VERSION,
      agentInfo: {
        name: 'flixa',
        title: 'Flixa',
        version: FLIXA_VERSION,
      },
      agentCapabilities: {
        loadSession: true,
        mcpCapabilities: {
          http: true,
          sse: true,
        },
        promptCapabilities: {
          embeddedContext: true,
        },
        sessionCapabilities: {
          list: {},
          additionalDirectories: {},
          resume: {},
        },
        auth: {
          logout: {},
        },
      },
      authMethods: [
        {
          id: 'flixa-login',
          name: 'Sign in to Flixa',
          description: 'Open Deni AI in a browser and authorize this Zed agent.',
        },
      ],
    };
  }

  /**
   * Tell the editor a session's slash commands, for its command menu. After the request
   * that made the session known to it has been answered, and not kept in the session's
   * history: the list is read again each time.
   */
  private announceCommands(sessionId: string, cwd: string, client?: acp.AgentContext): void {
    if (!client) {
      return;
    }
    setTimeout(() => {
      void client
        .notify(acp.methods.client.session.update, {
          sessionId,
          update: {
            sessionUpdate: 'available_commands_update',
            availableCommands: availableCommands(cwd),
          },
        } satisfies acp.SessionNotification)
        .catch(() => undefined);
    }, 0);
  }

  async newSession(
    params: acp.NewSessionRequest,
    client?: acp.AgentContext,
  ): Promise<acp.NewSessionResponse> {
    if (!(await getApiKey())) {
      throw acp.RequestError.authRequired(
        { methodId: 'flixa-login' },
        'Sign in to Flixa before creating a session.',
      );
    }

    const config = getConfig();
    const sessionId = randomUUID();
    const session: SessionState = {
      cwd: params.cwd,
      additionalDirectories: params.additionalDirectories || [],
      mcpServers: toClientMcpServers(params.mcpServers),
      input: [],
      model: config.model || DEFAULT_MODEL,
      reasoningEffort: config.reasoningEffort || DEFAULT_REASONING_EFFORT,
      approvalMode: config.approvalMode,
      modeId: 'agent',
      promptCount: 0,
      history: [],
    };
    this.sessions.set(sessionId, session);
    await this.persistSession(sessionId, session);
    this.announceCommands(sessionId, session.cwd, client);

    return {
      sessionId,
      modes: getModes(session.modeId),
      configOptions: await this.getConfigOptions(session),
    };
  }

  async loadSession(
    params: acp.LoadSessionRequest,
    client: acp.AgentContext,
  ): Promise<acp.LoadSessionResponse> {
    const session = await this.restoreSession(
      params.sessionId,
      params.cwd,
      params.additionalDirectories,
      params.mcpServers,
    );
    for (const notification of session.history) {
      await client.notify(acp.methods.client.session.update, notification);
    }
    this.announceCommands(params.sessionId, session.cwd, client);
    return {
      modes: getModes(session.modeId),
      configOptions: await this.getConfigOptions(session),
    };
  }

  async resumeSession(
    params: acp.ResumeSessionRequest,
    client?: acp.AgentContext,
  ): Promise<acp.ResumeSessionResponse> {
    const session = await this.restoreSession(
      params.sessionId,
      params.cwd,
      params.additionalDirectories,
      params.mcpServers,
    );
    this.announceCommands(params.sessionId, session.cwd, client);
    return {
      modes: getModes(session.modeId),
      configOptions: await this.getConfigOptions(session),
    };
  }

  async listSessions(params: acp.ListSessionsRequest): Promise<acp.ListSessionsResponse> {
    const persisted = await this.sessionStore.list();
    const sessions = persisted
      .filter(({ session }) => !params.cwd || samePath(session.cwd, params.cwd))
      .sort((left, right) => right.session.updatedAt.localeCompare(left.session.updatedAt))
      .map(({ sessionId, session }) => ({
        sessionId,
        cwd: session.cwd,
        additionalDirectories: session.additionalDirectories,
        title: 'Flixa',
        updatedAt: session.updatedAt,
      }));
    return { sessions };
  }

  async authenticate(params: acp.AuthenticateRequest): Promise<acp.AuthenticateResponse> {
    if (params.methodId !== 'flixa-login') {
      throw acp.RequestError.invalidParams(
        undefined,
        `Unsupported authentication method: ${params.methodId}`,
      );
    }

    const existingKey = await getApiKey();
    if (existingKey) {
      return {};
    }

    const session = await initiateDeviceAuth({ headers: getClientHeaders() });
    console.error(
      `[Flixa] Open ${session.verificationUrl} to complete login. Code: ${session.userCode}`,
    );
    openUrl(session.verificationUrl);

    const outcome = await waitForDeviceAuth(session, {
      headers: getClientHeaders(),
      timeoutMs: Math.max(session.expiresIn, 60) * 1000,
      maxConsecutiveFailures: Number.POSITIVE_INFINITY,
      onPollError: (error) =>
        console.error(
          '[Flixa] Device auth poll failed',
          error instanceof Error ? error.message : String(error),
        ),
    });

    switch (outcome.status) {
      case 'approved':
        await setApiKey(outcome.apiKey);
        console.error('[Flixa] Login completed');
        return {};
      case 'api_key_unavailable':
      case 'api_key_limit_reached':
        throw acp.RequestError.internalError(undefined, describeDeviceAuthKeyProblem(outcome));
      case 'expired':
        throw acp.RequestError.internalError(undefined, 'Flixa login expired. Please try again.');
      case 'invalid_code':
      case 'error':
        throw acp.RequestError.internalError(undefined, 'Flixa login failed. Please try again.');
      case 'timed_out':
      case 'cancelled':
        throw acp.RequestError.internalError(undefined, 'Flixa login timed out. Please try again.');
    }
  }

  async logout(_params: acp.LogoutRequest): Promise<acp.LogoutResponse> {
    await setApiKey(undefined);
    return {};
  }

  async setSessionMode(params: acp.SetSessionModeRequest): Promise<acp.SetSessionModeResponse> {
    const session = this.requireSession(params.sessionId);
    if (params.modeId !== 'agent' && params.modeId !== 'chat') {
      throw acp.RequestError.invalidParams(undefined, `Unsupported mode: ${params.modeId}`);
    }
    session.modeId = params.modeId;
    await this.persistSession(params.sessionId, session);
    return {};
  }

  async setSessionConfigOption(
    params: acp.SetSessionConfigOptionRequest,
  ): Promise<acp.SetSessionConfigOptionResponse> {
    const session = this.requireSession(params.sessionId);
    const value = 'value' in params && typeof params.value === 'string' ? params.value : '';

    switch (params.configId) {
      case 'model':
        session.model = value;
        this.syncReasoningEffort(session, this.getModelDefinition(value)?.reasoningEfforts);
        break;
      case 'reasoning_effort':
        if (
          !isReasoningEffort(value) ||
          !getAvailableReasoningEfforts(
            session.model,
            this.getModelDefinition(session.model)?.reasoningEfforts,
          ).includes(value)
        ) {
          throw acp.RequestError.invalidParams(undefined, `Unsupported reasoning effort: ${value}`);
        }
        session.reasoningEffort = value;
        break;
      case 'approval_mode': {
        const mode = parseApprovalMode(value);
        if (!mode) {
          throw acp.RequestError.invalidParams(undefined, `Unsupported approval mode: ${value}`);
        }
        session.approvalMode = mode;
        break;
      }
      default:
        throw acp.RequestError.invalidParams(
          undefined,
          `Unsupported configuration option: ${params.configId}`,
        );
    }

    await this.persistSession(params.sessionId, session);
    return { configOptions: await this.getConfigOptions(session) };
  }

  async prompt(params: acp.PromptRequest, client: acp.AgentContext): Promise<acp.PromptResponse> {
    const session = this.requireSession(params.sessionId);
    session.pendingPrompt?.abort();
    const controller = new AbortController();
    session.pendingPrompt = controller;

    try {
      const typed = await promptBlocksToText(params.prompt, session);
      // A command that stands for a prompt (/init, /review, the user's own) is sent as
      // that prompt; this agent's own commands are answered here.
      const command = resolveAgentCommand(
        typed,
        loadCustomCommands(session.cwd, { reserved: OWN_SLASH_COMMANDS }),
        { compacts: false },
      );
      if (command?.kind === 'context') {
        // What the next request would hold, by kind of content. Nothing is sent.
        const agent = session.modeId === 'agent';
        const parts = responsesContextParts({
          items: session.input,
          instructions: await this.systemPrompt(
            agent ? AGENT_SYSTEM_PROMPT : CHAT_SYSTEM_PROMPT,
            session,
          ),
          tools: agent ? CORE_TOOLS.map(toFunctionToolDefinition) : [],
        });
        await this.sendMessage(params.sessionId, client, contextReport(parts), 'agent');
        return { stopReason: 'end_turn' };
      }
      if (command?.kind === 'mcp') {
        // The servers and their tools, or one approved, started again or signed in to
        // (the sign-in's address is shown while the browser is open). Nothing is sent.
        const reply = await runMcpCommand(command.args, session.cwd, {
          clientServers: session.mcpServers,
          signal: controller.signal,
          onNotice: (text) =>
            void this.sendMessage(params.sessionId, client, `${text}\n\n`, 'agent').catch(
              () => undefined,
            ),
        });
        await this.sendMessage(params.sessionId, client, reply, 'agent');
        return { stopReason: 'end_turn' };
      }
      // A quick note (`# use pnpm here`) or `/memory`: saved or shown, and nothing is sent.
      const memory =
        command?.kind === 'memory'
          ? runMemoryCommand(command.args, session.cwd)
          : saveMemoryShortcut(typed, session.cwd);
      if (memory !== null) {
        await this.sendMessage(params.sessionId, client, memory, 'agent');
        return { stopReason: 'end_turn' };
      }
      if (
        command?.kind !== 'prompt' &&
        (await this.handleSlashCommand(session, params, client, controller.signal))
      ) {
        return { stopReason: 'end_turn' };
      }

      let promptText = command?.kind === 'prompt' ? command.prompt : typed;
      if (!promptText.trim()) {
        await this.sendMessage(params.sessionId, client, 'Please provide a text prompt.', 'agent');
        return { stopReason: 'end_turn' };
      }

      // The user's UserPromptSubmit hooks see the message, and may refuse it or add to it.
      const promptGuards = loadToolGuards(session.cwd, params.sessionId);
      // For the SessionStart hooks: a session with prompts behind it was taken up again.
      promptGuards.sessionSource = session.promptCount > 0 ? 'resume' : 'startup';
      const prepared = await runUserPromptHooks(promptText, promptGuards, controller.signal, typed);
      if (prepared.blockedReason) {
        await this.sendMessage(params.sessionId, client, prepared.blockedReason, 'agent');
        return { stopReason: 'end_turn' };
      }
      promptText = prepared.prompt;

      session.promptCount += 1;
      session.latestPrompt = promptText;
      session.input.push({
        role: 'user',
        content: await this.buildUserPrompt(promptText, session),
      });
      const usage =
        session.modeId === 'chat'
          ? await this.runChatTurn(session, params.sessionId, client, controller.signal)
          : await this.runAgentTurn(session, params.sessionId, client, controller.signal);

      // What the user's Stop hooks say is shown after the reply.
      const notices = await runStopHooks(
        loadToolGuards(session.cwd, params.sessionId),
        controller.signal,
      );
      if (notices.length > 0) {
        await this.sendMessage(params.sessionId, client, notices.join('\n'), 'agent');
      }

      return {
        stopReason: 'end_turn',
        usage: usage ? mapUsage(usage) : undefined,
      };
    } catch (error) {
      if (controller.signal.aborted) {
        return { stopReason: 'cancelled' };
      }
      const message = formatApiError(error);
      await this.sendMessage(params.sessionId, client, message, 'agent');
      return { stopReason: 'end_turn' };
    } finally {
      if (session.pendingPrompt === controller) {
        session.pendingPrompt = undefined;
      }
      await this.persistSession(params.sessionId, session);
    }
  }

  async cancel(params: acp.CancelNotification): Promise<void> {
    this.sessions.get(params.sessionId)?.pendingPrompt?.abort();
  }

  /**
   * A system prompt with the project's context after it, as every Flixa client gives it:
   * the instruction files of the folder hierarchy, a git snapshot, and commit guidance
   * for a message that asks for a commit.
   */
  private async systemPrompt(base: string, session: SessionState): Promise<string> {
    const context = await buildProjectContext(session.cwd, {
      latestUserPrompt: session.latestPrompt,
    });
    return context ? `${base}\n\n${context}` : base;
  }

  private async runChatTurn(
    session: SessionState,
    sessionId: string,
    client: acp.AgentContext,
    signal: AbortSignal,
  ): Promise<ResponseUsage | undefined> {
    const result = await runAgentLoop({
      client: await getResponsesClient(),
      model: session.model,
      instructions: await this.systemPrompt(CHAT_SYSTEM_PROMPT, session),
      input: session.input,
      tools: [],
      host: this.createHost(session),
      approval: 'MANUAL_APPROVE',
      reasoningEffort: session.reasoningEffort,
      signal,
      maxSteps: 1,
      onEvent: async (event) => {
        if (event.type === 'assistant_message' && event.text) {
          await this.sendMessage(sessionId, client, event.text, 'agent');
        }
      },
    });
    session.input = result.items;
    return result.usage;
  }

  private async runAgentTurn(
    session: SessionState,
    sessionId: string,
    client: acp.AgentContext,
    signal: AbortSignal,
  ): Promise<ResponseUsage | undefined> {
    const config = getConfig();
    const responsesClient = await getResponsesClient();
    // What the user set up for the agent in this workspace, as in every Flixa client:
    // skills, permission rules, hooks, and MCP servers (the editor's own among them).
    const features = await withMcpServers(
      loadAgentFeatures(session.cwd, {
        sessionId,
        requestApproval: (request) =>
          this.requestToolPermission(session, sessionId, client, request),
      }),
      session.cwd,
      { clientServers: session.mcpServers, signal },
    );
    // With sub-agents: the Task tool, and the built-in and the user's own definitions.
    const result = await runAgentLoop(
      withSubagents(
        {
          client: responsesClient,
          model: session.model,
          instructions: [
            await this.systemPrompt(AGENT_SYSTEM_PROMPT, session),
            ...features.promptBlocks,
          ].join('\n\n'),
          input: session.input,
          tools: [
            ...CORE_TOOLS,
            ...features.tools,
            createWebSearchTool(responsesClient),
            createAskUserQuestionTool((questions) => this.askUser(sessionId, client, questions)),
          ],
          host: this.createHost(session),
          approval: session.approvalMode,
          beforeToolCall: features.beforeToolCall,
          afterToolCall: features.afterToolCall,
          requestApproval: features.requestApproval,
          reviewToolCall: (request) =>
            reviewCommandSafety({
              client: responsesClient,
              model: session.model,
              command:
                typeof request.call.input.command === 'string' ? request.call.input.command : '',
              reason: request.modelReason,
              reasoningEffort: getAvailableReasoningEfforts(
                session.model,
                this.getModelDefinition(session.model)?.reasoningEfforts,
              ).includes('low')
                ? 'low'
                : undefined,
              signal,
            }),
          reasoningEffort: session.reasoningEffort,
          signal,
          maxSteps: config.maxAgentIterations,
          compaction: { thresholdTokens: config.compactTokenThreshold },
          beforeCompact: features.beforeCompact,
          onEvent: (event) => this.handleAgentEvent(session, sessionId, client, event),
        },
        session.cwd,
        undefined,
        features.guards,
      ),
    );
    session.input = result.items;

    if (result.stopReason === 'max_steps') {
      await this.sendMessage(sessionId, client, 'Maximum agent iterations reached.', 'agent');
    }
    return result.usage;
  }

  private createHost(session: SessionState) {
    return createNodeToolHost({
      workspaceRoot: session.cwd,
      additionalRoots: session.additionalDirectories,
      // The user's sandbox for shell commands, when they turned it on.
      sandbox: createCommandSandbox(session.cwd, {
        additionalRoots: session.additionalDirectories,
        bundledHelper: BUNDLED_SANDBOX_HELPER,
      }),
    });
  }

  private async handleAgentEvent(
    session: SessionState,
    sessionId: string,
    client: acp.AgentContext,
    event: AgentEvent,
  ): Promise<void> {
    switch (event.type) {
      case 'compacted':
        session.input = event.items;
        await this.sendMessage(sessionId, client, 'Context compacted.', 'agent');
        return;
      case 'assistant_message':
        if (event.text) {
          await this.sendMessage(sessionId, client, event.text, 'agent');
        }
        return;
      case 'tool_call_started':
        await this.sendSessionUpdate(sessionId, client, {
          sessionUpdate: 'tool_call',
          ...toAcpToolCall(event.call, session),
          status: 'pending',
        });
        return;
      case 'tool_execution_started':
        await this.updateToolCall(client, sessionId, event.call, 'in_progress');
        return;
      case 'tool_output':
        await this.updateToolCall(client, sessionId, event.call, 'in_progress', event.output);
        return;
      case 'tool_call_finished':
        if (event.denied) {
          await this.updateToolCall(
            client,
            sessionId,
            event.call,
            'failed',
            event.denialReason ?? event.result.summary,
          );
          return;
        }
        await this.updateToolCall(
          client,
          sessionId,
          event.call,
          event.result.ok ? 'completed' : 'failed',
          event.result.displayOutput || event.result.output,
          event.result,
        );
        return;
      default:
        return;
    }
  }

  private async requestToolPermission(
    session: SessionState,
    sessionId: string,
    client: acp.AgentContext,
    request: ToolApprovalRequest,
  ): Promise<boolean> {
    const response = await client.request<acp.RequestPermissionResponse>(
      acp.methods.client.session.requestPermission,
      {
        sessionId,
        toolCall: {
          ...toAcpToolCall(request.call, session),
          status: 'pending',
        },
        options: [
          { optionId: 'allow', name: 'Allow this action', kind: 'allow_once' },
          { optionId: 'reject', name: 'Reject this action', kind: 'reject_once' },
        ],
      },
    );
    return response.outcome.outcome === 'selected' && response.outcome.optionId === 'allow';
  }

  /**
   * The agent's questions to the user, each as a permission request whose options are the
   * question's: what ACP has for asking. The user picks one option of each (ACP has no
   * way to pick several, or to type an answer); a cancelled request dismisses them all.
   */
  private async askUser(
    sessionId: string,
    client: acp.AgentContext,
    questions: readonly UserQuestion[],
  ): Promise<string[][] | null> {
    const answers: string[][] = [];
    for (const question of questions) {
      const described = question.options
        .filter((option) => option.description)
        .map((option) => `- ${option.label}: ${option.description}`)
        .join('\n');
      const toolCallId = `ask-${randomUUID()}`;
      const response = await client.request<acp.RequestPermissionResponse>(
        acp.methods.client.session.requestPermission,
        {
          sessionId,
          toolCall: {
            toolCallId,
            title: question.question,
            kind: 'other',
            status: 'pending',
            ...(described
              ? { content: [{ type: 'content', content: { type: 'text', text: described } }] }
              : {}),
          },
          options: question.options.map((option, index) => ({
            optionId: `option-${index}`,
            name: option.label,
            kind: 'allow_once' as const,
          })),
        },
      );
      const chosen =
        response.outcome.outcome === 'selected'
          ? question.options[Number(response.outcome.optionId.replace('option-', ''))]
          : undefined;
      await this.sendSessionUpdate(sessionId, client, {
        sessionUpdate: 'tool_call_update',
        toolCallId,
        status: chosen ? 'completed' : 'failed',
        content: [
          { type: 'content', content: { type: 'text', text: chosen?.label ?? 'Not answered' } },
        ],
      });
      if (!chosen) {
        return null;
      }
      answers.push([chosen.label]);
    }
    return answers;
  }

  private async updateToolCall(
    client: acp.AgentContext,
    sessionId: string,
    toolCall: AgentToolCall,
    status: acp.ToolCallStatus,
    text?: string,
    result?: ToolResult,
  ): Promise<void> {
    const content: acp.ToolCallContent[] = [];
    const change = result?.fileChange;
    if (change) {
      content.push({
        type: 'diff',
        path: change.path.absolute,
        oldText: change.oldText,
        newText: change.newText,
      });
    } else if (text) {
      content.push({
        type: 'content',
        content: { type: 'text', text: trimText(text) },
      });
    }

    await this.sendSessionUpdate(sessionId, client, {
      sessionUpdate: 'tool_call_update',
      toolCallId: toolCall.callId,
      status,
      content: content.length > 0 ? content : undefined,
      rawOutput: text || undefined,
    });
  }

  private async handleSlashCommand(
    session: SessionState,
    params: acp.PromptRequest,
    client: acp.AgentContext,
    signal: AbortSignal,
  ): Promise<boolean> {
    const promptText = await promptBlocksToText(params.prompt, session);
    const parsed = parseSlashCommand(promptText);
    if (!parsed) {
      return false;
    }

    switch (parsed.name) {
      case 'help':
        await this.sendMessage(params.sessionId, client, SLASH_HELP, 'agent');
        return true;
      case 'clear':
      case 'new':
        session.input = [];
        await this.sendMessage(params.sessionId, client, 'Context cleared.', 'agent');
        return true;
      case 'stop':
        session.pendingPrompt?.abort();
        return true;
      case 'agent':
        session.modeId = 'agent';
        await this.sendMessage(params.sessionId, client, 'Switched to agent mode.', 'agent');
        return true;
      case 'chat':
        session.modeId = 'chat';
        await this.sendMessage(params.sessionId, client, 'Switched to chat mode.', 'agent');
        return true;
      case 'model':
        await this.handleModelCommand(session, parsed.args, params.sessionId, client);
        return true;
      case 'approval':
        await this.handleApprovalCommand(session, parsed.args, params.sessionId, client);
        return true;
      case 'compact':
        await this.handleCompactCommand(
          session,
          params.sessionId,
          client,
          signal,
          parsed.args.join(' '),
        );
        return true;
      default:
        await this.sendMessage(
          params.sessionId,
          client,
          `Unknown command: /${parsed.name}\n\n${SLASH_HELP}`,
          'agent',
        );
        return true;
    }
  }

  private async handleModelCommand(
    session: SessionState,
    args: string[],
    sessionId: string,
    client: acp.AgentContext,
  ): Promise<void> {
    const models = await this.getModels(session.cwd);
    if (args.length === 0) {
      const currentName = models.find((model) => model.id === session.model)?.name ?? session.model;
      await this.sendMessage(
        sessionId,
        client,
        `Current model: ${currentName}\n\nAvailable models:\n${models.map((model) => `- ${model.name}`).join('\n')}`,
        'agent',
      );
      return;
    }
    const requested = args.join(' ');
    const match =
      models.find((model) => model.id === requested) ||
      models.find(
        (model) =>
          model.id.toLowerCase() === requested.toLowerCase() ||
          model.name.toLowerCase() === requested.toLowerCase(),
      );
    if (!match) {
      await this.sendMessage(sessionId, client, `Unknown model: ${requested}`, 'agent');
      return;
    }
    session.model = match.id;
    this.syncReasoningEffort(session, match.reasoningEfforts);
    await this.sendMessage(sessionId, client, `Model set to ${match.name}.`, 'agent');
  }

  private async handleApprovalCommand(
    session: SessionState,
    args: string[],
    sessionId: string,
    client: acp.AgentContext,
  ): Promise<void> {
    if (args.length === 0) {
      await this.sendMessage(
        sessionId,
        client,
        `Current approval mode: ${formatApprovalMode(session.approvalMode)}\n\nOptions: auto, safe, manual, all`,
        'agent',
      );
      return;
    }
    const mode = parseApprovalMode(args[0]);
    if (!mode) {
      await this.sendMessage(
        sessionId,
        client,
        'Unknown approval mode. Options: auto, safe, manual, all',
        'agent',
      );
      return;
    }
    session.approvalMode = mode;
    await this.sendMessage(
      sessionId,
      client,
      `Approval mode set to ${formatApprovalMode(mode)}.`,
      'agent',
    );
  }

  private async handleCompactCommand(
    session: SessionState,
    sessionId: string,
    client: acp.AgentContext,
    signal: AbortSignal,
    instructions: string,
  ): Promise<void> {
    if (session.input.length === 0) {
      await this.sendMessage(sessionId, client, 'Nothing to compact.', 'agent');
      return;
    }
    const before = estimateTokens(session.input);
    await runPreCompactHooks(
      loadToolGuards(session.cwd, sessionId),
      'manual',
      instructions,
      signal,
    );
    const compacted = await compactOnRequest({
      items: session.input,
      generate: createResponsesSummarizer({
        client: await getResponsesClient(),
        model: session.model,
        signal,
      }),
      instructions,
    });
    if (signal.aborted) {
      return;
    }
    session.input = compacted.items;
    await this.sendMessage(
      sessionId,
      client,
      `Context compacted (~${before.toLocaleString()} tokens before).`,
      'agent',
    );
  }

  private async getModels(cwd: string): Promise<ModelDefinition[]> {
    const cached = this.modelCache.get(cwd);
    if (cached) {
      return cached;
    }
    const models = await listModels();
    this.modelCache.set(cwd, models);
    return models;
  }

  private getModelDefinition(
    modelId: string,
    models?: ModelDefinition[],
  ): ModelDefinition | undefined {
    const candidates = models ?? Array.from(this.modelCache.values()).flat();
    return candidates.find((model) => model.id === modelId);
  }

  private async getConfigOptions(session: SessionState): Promise<acp.SessionConfigOption[]> {
    const models = await this.getModels(session.cwd);
    const availableModels = models.some((model) => model.id === session.model)
      ? models
      : [{ id: session.model, name: session.model }, ...models];
    const modelDefinition = this.getModelDefinition(session.model, availableModels);
    const availableEfforts = getAvailableReasoningEfforts(
      session.model,
      modelDefinition?.reasoningEfforts,
    );
    this.syncReasoningEffort(session, modelDefinition?.reasoningEfforts);
    const configOptions: acp.SessionConfigOption[] = [
      {
        type: 'select',
        id: 'model',
        name: 'Model',
        category: 'model',
        currentValue: session.model,
        options: availableModels.map((model) => ({ value: model.id, name: model.name })),
      },
    ];
    if (availableEfforts.length > 0) {
      configOptions.push({
        type: 'select',
        id: 'reasoning_effort',
        name: 'Reasoning effort',
        category: 'thought_level',
        currentValue: session.reasoningEffort ?? availableEfforts[0],
        options: availableEfforts.map((effort) => ({
          value: effort,
          name: getReasoningEffortLabel(effort),
        })),
      });
    }
    configOptions.push({
      type: 'select',
      id: 'approval_mode',
      name: 'Approval mode',
      currentValue: formatApprovalMode(session.approvalMode),
      options: [
        { value: 'auto', name: 'Auto Approve' },
        { value: 'safe', name: 'Safe Approve' },
        { value: 'manual', name: 'Manual Approve' },
        { value: 'all', name: 'All Approve' },
      ],
    });
    return configOptions;
  }

  private syncReasoningEffort(session: SessionState, modelEfforts?: ModelReasoningEfforts): void {
    const availableEfforts = getAvailableReasoningEfforts(session.model, modelEfforts);
    if (availableEfforts.length === 0) {
      session.reasoningEffort = undefined;
      return;
    }
    if (!session.reasoningEffort || !availableEfforts.includes(session.reasoningEffort)) {
      session.reasoningEffort = availableEfforts.includes('medium')
        ? 'medium'
        : availableEfforts[0];
    }
  }

  private async buildUserPrompt(promptText: string, session: SessionState): Promise<string> {
    if (session.promptCount > 1) {
      return promptText;
    }
    const workspaceContext = await getWorkspaceContext({
      cwd: session.cwd,
      additionalDirectories: session.additionalDirectories,
      signal: session.pendingPrompt?.signal || new AbortController().signal,
    });
    return `User request: ${promptText}\n\nWorkspace: ${session.cwd}\nAdditional workspace roots: ${session.additionalDirectories.join(', ') || 'none'}${workspaceContext ? `\n\n${workspaceContext}` : ''}`;
  }

  private async sendMessage(
    sessionId: string,
    client: acp.AgentContext,
    text: string,
    role: 'agent' | 'thought',
  ): Promise<void> {
    await this.sendSessionUpdate(sessionId, client, {
      sessionUpdate: role === 'thought' ? 'agent_thought_chunk' : 'agent_message_chunk',
      content: { type: 'text', text },
      messageId: `message-${randomUUID()}`,
    });
  }

  private async sendSessionUpdate(
    sessionId: string,
    client: acp.AgentContext,
    update: acp.SessionUpdate,
  ): Promise<void> {
    const notification: acp.SessionNotification = { sessionId, update };
    const session = this.sessions.get(sessionId);
    if (session) {
      session.history.push(notification);
      await this.persistSession(sessionId, session);
    }
    await client.notify(acp.methods.client.session.update, notification);
  }

  private requireSession(sessionId: string): SessionState {
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw acp.RequestError.resourceNotFound(sessionId);
    }
    return session;
  }

  private async restoreSession(
    sessionId: string,
    cwd: string,
    additionalDirectories: string[] | undefined,
    mcpServers: acp.McpServer[] | undefined,
  ): Promise<SessionState> {
    let session = this.sessions.get(sessionId);
    if (!session) {
      const persisted = await this.sessionStore.get(sessionId);
      if (!persisted) {
        throw acp.RequestError.resourceNotFound(sessionId);
      }
      session = fromPersistedSession(persisted);
      this.sessions.set(sessionId, session);
    }

    if (!samePath(session.cwd, cwd)) {
      throw acp.RequestError.invalidParams(
        { sessionId, cwd },
        'The requested workspace does not match the saved session.',
      );
    }

    session.additionalDirectories = additionalDirectories ? [...additionalDirectories] : [];
    session.mcpServers = toClientMcpServers(mcpServers);
    await this.persistSession(sessionId, session);
    return session;
  }

  private async persistSession(sessionId: string, session: SessionState): Promise<void> {
    try {
      await this.sessionStore.save(sessionId, {
        cwd: session.cwd,
        additionalDirectories: [...session.additionalDirectories],
        input: session.input,
        model: session.model,
        reasoningEffort: session.reasoningEffort,
        approvalMode: session.approvalMode,
        modeId: session.modeId,
        promptCount: session.promptCount,
        history: session.history,
        updatedAt: new Date().toISOString(),
      });
    } catch (error) {
      console.error(
        '[Flixa] Failed to persist session',
        sessionId,
        error instanceof Error ? error.message : String(error),
      );
    }
  }
}

async function promptBlocksToText(
  blocks: acp.ContentBlock[],
  session: SessionState,
): Promise<string> {
  const parts: string[] = [];
  for (const block of blocks) {
    if (block.type === 'text') {
      parts.push(block.text);
      continue;
    }
    if (block.type === 'resource_link') {
      parts.push(`Referenced resource: ${block.uri}`);
      continue;
    }
    if (block.type === 'resource') {
      const resource = block.resource;
      if ('text' in resource && typeof resource.text === 'string') {
        parts.push(resource.text);
      } else if ('uri' in resource && typeof resource.uri === 'string') {
        parts.push(`Referenced resource: ${resource.uri}`);
      }
    }
  }
  void session;
  return parts.join('\n\n');
}

function parseSlashCommand(message: string): { name: string; args: string[] } | null {
  const trimmed = message.trim();
  if (!trimmed.startsWith('/')) {
    return null;
  }
  const parts = trimmed.slice(1).split(/\s+/).filter(Boolean);
  if (parts.length === 0) {
    return null;
  }
  return { name: parts[0].toLowerCase(), args: parts.slice(1) };
}

function getModes(currentModeId: 'agent' | 'chat'): acp.SessionModeState {
  return {
    currentModeId,
    availableModes: [
      { id: 'agent', name: 'Agent', description: 'Use tools to complete coding tasks.' },
      { id: 'chat', name: 'Chat', description: 'Answer coding questions without changing files.' },
    ],
  };
}

function formatApiError(error: unknown): string {
  if (error instanceof FlixaApiError) {
    if (error.status === 401 || error.code === 'invalid_key' || error.code === 'expired_key') {
      return 'Flixa API key is invalid or expired. Use the Flixa login flow and try again.';
    }
    if (error.code === 'USAGE_LIMIT_EXCEEDED') {
      return `Flixa usage limit reached: ${error.message}`;
    }
    return `[API Error] ${error.message}`;
  }
  return error instanceof Error ? `[API Error] ${error.message}` : `[API Error] ${String(error)}`;
}

function trimText(value: string): string {
  return value.length > 200_000 ? value.slice(-200_000) : value;
}

function mapUsage(usage: ResponseUsage): acp.Usage {
  return {
    inputTokens: usage.input_tokens ?? 0,
    outputTokens: usage.output_tokens ?? 0,
    totalTokens: usage.total_tokens ?? 0,
  };
}

function fromPersistedSession(session: PersistedSession): SessionState {
  return {
    cwd: session.cwd,
    additionalDirectories: [...session.additionalDirectories],
    mcpServers: toClientMcpServers(undefined),
    input: migrateLegacyResponseItems([...session.input]),
    model: session.model,
    reasoningEffort: session.reasoningEffort,
    approvalMode: session.approvalMode,
    modeId: session.modeId,
    promptCount: session.promptCount,
    history: [...session.history],
  };
}

function samePath(left: string, right: string): boolean {
  const normalizedLeft = path.normalize(path.resolve(left));
  const normalizedRight = path.normalize(path.resolve(right));
  return process.platform === 'win32'
    ? normalizedLeft.toLowerCase() === normalizedRight.toLowerCase()
    : normalizedLeft === normalizedRight;
}

type ClientMcpServers = NonNullable<McpOptions['clientServers']>;

/** The servers an ACP client sends with a session, as the core takes them. */
function toClientMcpServers(servers: readonly acp.McpServer[] | undefined): ClientMcpServers {
  const pairs = (entries: ReadonlyArray<{ name: string; value: string }>) =>
    Object.fromEntries(entries.map(({ name, value }) => [name, value]));
  return {
    source: 'the editor',
    // A server reached over ACP itself (`type: 'acp'`) is not one the agent can connect to.
    servers: (servers ?? []).flatMap((server): ClientMcpServers['servers'] => {
      if (!('type' in server)) {
        return [
          {
            name: server.name,
            config: {
              type: 'stdio',
              command: server.command,
              args: [...server.args],
              env: pairs(server.env),
            },
          },
        ];
      }
      return server.type === 'http' || server.type === 'sse'
        ? [
            {
              name: server.name,
              config: { type: server.type, url: server.url, headers: pairs(server.headers) },
            },
          ]
        : [];
    }),
  };
}

const ACP_TOOL_KINDS: Record<ToolCategory, acp.ToolKind> = {
  read: 'read',
  search: 'search',
  edit: 'edit',
  delete: 'delete',
  execute: 'execute',
  network: 'fetch',
  mcp: 'other',
  other: 'other',
};

/** The ACP tool-call fields Zed shows for a core tool call. */
export function toAcpToolCall(
  call: AgentToolCall,
  session: Pick<SessionState, 'cwd'>,
): {
  toolCallId: string;
  name: string;
  title: string;
  kind: acp.ToolKind;
  locations: Array<{ path: string }>;
  rawInput: Record<string, unknown>;
} {
  const target = call.input.file_path ?? call.input.path;
  const locations =
    typeof target === 'string' && target
      ? [{ path: path.resolve(session.cwd, target) }]
      : call.category === 'execute' || call.category === 'search'
        ? [{ path: session.cwd }]
        : [];
  return {
    toolCallId: call.callId,
    name: call.name,
    title: call.title,
    kind: ACP_TOOL_KINDS[call.category],
    locations,
    rawInput: call.input,
  };
}
