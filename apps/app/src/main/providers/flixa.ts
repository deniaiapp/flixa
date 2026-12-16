import { tm } from "../messages";
import { approvalKey } from "./approval-key";
import { homedir } from "node:os";
import {
  createClientHeaders,
  fetchDeniUsage,
  fetchFlixaModels,
  getUsageSummary,
  initiateDeviceAuth,
  resolveFlixaBaseUrl,
  waitForDeviceAuth,
  describeDeviceAuthKeyProblem,
  usageUnitsToUsd,
} from "@deniai/flixa-api-client";
import {
  compactOnRequest,
  contextReport,
  CORE_TOOLS,
  createAskUserQuestionTool,
  createWebSearchTool,
  createResponse,
  createResponsesSummarizer,
  estimateTokens,
  listAgentCommands,
  MAX_TRANSCRIPT_CHARS,
  resolveAgentCommand,
  reviewCommandSafety,
  runAgentLoop,
  toFunctionToolDefinition,
  type AgentEvent,
  type ResponsesClientConfig,
} from "@deniai/flixa-core";
import {
  connectExternalTool,
  createCommandSandbox,
  createNodeToolHost,
  disconnectExternalTool,
  externalToolState,
  loadAgentFeatures,
  loadCustomCommands,
  runMcpCommand,
  runPreCompactHooks,
  runMemoryCommand,
  saveMemoryShortcut,
  withMcpServers,
  withSubagents,
} from "@deniai/flixa-core/node";
import {
  DEFAULT_SETTINGS,
  EXTERNAL_TOOL_IDS,
  flixaCompactThreshold,
  type AgentCommand,
  type ExternalToolId,
  type ExternalToolStatus,
  type FlixaLoginEvent,
  type FlixaUsage,
  type ModelOption,
  type ProviderStatus,
} from "../../shared/types";
import { buildAgentInstructions } from "../prompts";
import type { Secrets } from "../secrets";
import { FLIXA_APPROVAL_MODES } from "./approval";
import { responsesContextParts } from "./context-parts";
import { toDataUrl, type RunImage } from "../attachments";
import { cleanTitle, TITLE_INSTRUCTIONS, titleRequest } from "../titles";
import { ThreadShells } from "./shells";
import { SteerInbox } from "./steer";
import { toolInputText } from "./tool-input";
import {
  errorMessage,
  type Provider,
  type ProviderHost,
  type RunContext,
  type RunOutcome,
  type SteerMessage,
  type TitleRequest,
} from "./types";
import { BUNDLED_SANDBOX_HELPER } from "../sandbox";

/**
 * Flixa's light models, for the work around a run (thread titles, the AI safety review of
 * shell commands) rather than the run itself. The next one is asked when a request fails.
 */
export const FLIXA_LIGHT_MODELS: readonly string[] = [
  "openai/gpt-6-luna",
  "anthropic/claude-haiku-5.5",
];

export class FlixaProvider implements Provider {
  readonly id = "flixa" as const;
  label = "Deni AI Flixa";
  readonly kind = "flixa" as const;
  private login: AbortController | null = null;
  private readonly shells = new ThreadShells();
  private readonly inbox = new SteerInbox();
  /** Each model's context window, from the model list last read. */
  private windows: Map<string, number> | null = null;

  constructor(
    private readonly secrets: Secrets,
    private readonly version: string,
    /** The size at which a conversation is summarized (`Settings.flixaCompactAt`). */
    private readonly compactAt: () => Promise<number> = async () => DEFAULT_SETTINGS.flixaCompactAt,
  ) {}

  private headers(): Record<string, string> {
    return createClientHeaders({ kind: "app", version: this.version });
  }

  private async apiKey(): Promise<string | null> {
    return (await this.secrets.get("flixaApiKey")) ?? process.env["FLIXA_API_KEY"] ?? null;
  }

  async status(): Promise<ProviderStatus> {
    return (await this.apiKey())
      ? { state: "ready" }
      : { state: "signed_out", detail: tm("flixaSignIn") };
  }

  async listModels(): Promise<ModelOption[]> {
    const models = await fetchFlixaModels({
      apiKey: (await this.apiKey()) ?? undefined,
      headers: this.headers(),
    });
    this.windows = new Map(
      models.flatMap((model) =>
        model.contextWindow ? [[model.id, model.contextWindow] as const] : [],
      ),
    );
    // The server lists the default model first-class; keep it at the top.
    return models
      .toSorted((a, b) => Number(b.default) - Number(a.default))
      .map((model) => {
        const efforts = Array.isArray(model.efforts) ? model.efforts : undefined;
        // Medium is the app's starting effort wherever the model accepts it.
        const defaultEffort = efforts?.includes("medium") ? "medium" : efforts?.[0];
        return {
          id: model.id,
          label: model.label,
          efforts,
          defaultEffort,
          description: model.description || undefined,
          usageTier: model.usageTier ?? undefined,
          usageMultiplier: model.tokenUsageMultiplier,
          contextWindow: model.contextWindow,
          maxOutputTokens: model.maxOutputTokens,
          plan: model.tier,
        };
      });
  }

  /** Whether each tool Flixa can be set up in sends its requests to Flixa now. */
  externalTools(): ExternalToolStatus[] {
    const baseUrl = resolveFlixaBaseUrl();
    const home = homedir();
    // As the tools' own guides name them: a path under the home folder starts with `~`.
    const shown = (path: string) => (path.startsWith(home) ? `~${path.slice(home.length)}` : path);
    return EXTERNAL_TOOL_IDS.map((tool) => {
      const state = externalToolState(tool, { baseUrl });
      return { ...state, files: state.files.map(shown) };
    });
  }

  /**
   * Writes Flixa's address and this sign-in's key into a tool's own settings. The key goes
   * from here to the tool's files and nowhere else.
   */
  async connectTool(tool: ExternalToolId, opencodeVersion: string | null): Promise<void> {
    const apiKey = await this.apiKey();
    if (!apiKey) {
      throw new Error("Sign in with your Deni AI account first.");
    }
    connectExternalTool(tool, {
      apiKey,
      baseUrl: resolveFlixaBaseUrl(),
      ...(tool === "opencode"
        ? {
            // opencode lists only the models its settings name.
            models: await fetchFlixaModels({ apiKey, headers: this.headers() }),
            opencodeVersion,
          }
        : {}),
    });
  }

  /** Takes Flixa out of a tool's settings; what the user set there themselves stays. */
  async disconnectTool(tool: ExternalToolId): Promise<void> {
    const apiKey = await this.apiKey();
    disconnectExternalTool(tool, {
      baseUrl: resolveFlixaBaseUrl(),
      ...(apiKey ? { apiKey } : {}),
    });
  }

  /** The account's plan and monthly usage pool; null when signed out. */
  async usage(): Promise<FlixaUsage | null> {
    const apiKey = await this.apiKey();
    if (!apiKey) {
      return null;
    }
    const info = await fetchDeniUsage({ apiKey, headers: this.headers() });
    const summary = getUsageSummary(info);
    const limit = summary?.limit ?? null;
    const used = summary?.used ?? 0;
    return {
      plan: info.tier,
      isTeam: info.isTeam,
      limitUsd: limit === null ? null : usageUnitsToUsd(limit),
      usedUsd: usageUnitsToUsd(used),
      usedPercent:
        limit === null || limit <= 0 ? null : Math.max(0, Math.min(100, (used / limit) * 100)),
      periodEnd: summary?.periodEnd ?? info.periodEnd,
      maxModeEnabled: info.maxModeEnabled,
      ...(summary?.products
        ? {
            products: {
              chat: usageUnitsToUsd(summary.products.chat),
              flixa: usageUnitsToUsd(summary.products.flixa),
              run: usageUnitsToUsd(summary.products.run),
            },
          }
        : {}),
    };
  }

  /** Device login: show a code, wait for approval in the browser, store the key. */
  async startLogin(onEvent: (event: FlixaLoginEvent) => void): Promise<void> {
    this.login?.abort();
    const controller = new AbortController();
    this.login = controller;
    try {
      const session = await initiateDeviceAuth({ headers: this.headers() });
      onEvent({
        type: "code",
        userCode: session.userCode,
        verificationUrl: session.verificationUrl,
      });
      const outcome = await waitForDeviceAuth(session, {
        headers: this.headers(),
        signal: controller.signal,
      });
      if (outcome.status === "approved") {
        await this.secrets.set("flixaApiKey", outcome.apiKey);
        onEvent({ type: "done", ok: true });
        return;
      }
      onEvent({ type: "done", ok: false, message: describeLoginFailure(outcome) });
    } catch (error) {
      onEvent({
        type: "done",
        ok: false,
        message: error instanceof Error ? error.message : String(error),
      });
    } finally {
      if (this.login === controller) {
        this.login = null;
      }
    }
  }

  cancelLogin(): void {
    this.login?.abort();
    this.login = null;
  }

  async signOut(): Promise<void> {
    await this.secrets.delete("flixaApiKey");
  }

  async generateTitle(request: TitleRequest): Promise<string | null> {
    const apiKey = await this.apiKey();
    if (!apiKey) {
      return null;
    }
    const client: ResponsesClientConfig = { apiKey, headers: this.headers() };
    for (const model of FLIXA_LIGHT_MODELS) {
      try {
        const turn = await createResponse(
          client,
          {
            model,
            instructions: TITLE_INSTRUCTIONS,
            input: [{ role: "user", content: titleRequest(request.prompt) }],
            reasoningEffort: "low",
          },
          { signal: request.signal },
        );
        return cleanTitle(turn.text);
      } catch {
        if (request.signal.aborted) {
          return null;
        }
      }
    }
    return null;
  }

  async run(context: RunContext): Promise<RunOutcome> {
    // Messages for the turn are taken while it runs (see `steer`).
    this.inbox.open(context.thread.id);
    try {
      return await this.turn(context);
    } finally {
      this.inbox.close(context.thread.id);
    }
  }

  /**
   * Where the model's conversation is summarized: the size from Settings, or less for a
   * model whose context window does not hold that much.
   */
  private async compactThreshold(model: string): Promise<number> {
    if (!this.windows) {
      // The model list was not read yet in this session; the size alone decides if it fails.
      await this.listModels().catch(() => undefined);
    }
    return flixaCompactThreshold(await this.compactAt(), this.windows?.get(model));
  }

  private async turn(context: RunContext): Promise<RunOutcome> {
    const apiKey = await this.apiKey();
    if (!apiKey) {
      throw new Error("Sign in to Deni AI Flixa in Settings first.");
    }
    const client: ResponsesClientConfig = { apiKey, headers: this.headers() };
    const { thread, project, signal } = context;
    const host = createNodeToolHost({
      workspaceRoot: project.path,
      additionalRoots: project.extraPaths,
      background: this.shells.manager(thread.id),
      // The user's sandbox for shell commands, when they turned it on.
      sandbox: createCommandSandbox(project.path, {
        additionalRoots: project.extraPaths,
        bundledHelper: BUNDLED_SANDBOX_HELPER,
      }),
    });
    // Saved items hold references to attached images; the API gets them inline.
    const history = await context.imageRefs.hydrate(context.state.flixaItems ?? [], "dataUrl");
    /** Messages the loop took from the inbox, until it reports them in the conversation. */
    const taken: string[] = [];
    const thresholdTokens = await this.compactThreshold(thread.model);
    // What the user set up for the agent in this workspace, as in every Flixa client:
    // skills, permission rules, hooks, and MCP servers.
    const features = await withMcpServers(
      loadAgentFeatures(project.path, {
        sessionId: thread.id,
        // A thread with a conversation is one taken up again (after a restart of the app).
        resumed: history.length > 0,
        requestApproval: (request) =>
          context.requestApproval(
            request.call.callId,
            request.modelReason ?? request.reason,
            approvalKey(request.call.name, request.call.input),
          ),
      }),
      project.path,
      { signal },
    );
    const instructions = [
      await buildAgentInstructions(project.path, project.extraPaths, context.prompt),
      ...features.promptBlocks,
    ].join("\n\n");
    const tools = [
      ...CORE_TOOLS,
      ...this.shells.tools(thread.id),
      ...features.tools,
      createWebSearchTool(client),
      // The agent's questions show with the tool call that asks them.
      ...(context.askUser
        ? [
            createAskUserQuestionTool(async (questions, call) =>
              call.callId ? ((await context.askUser?.(call.callId, questions)) ?? null) : null,
            ),
          ]
        : []),
    ];
    /** Compactions of this turn so far; each one's number is its id in the reply. */
    let compactions = 0;

    // A slash command: the app answers it, or the model gets the prompt it stands for.
    const command = resolveAgentCommand(context.prompt, loadCustomCommands(project.path), {
      compacts: true,
    });
    if (command?.kind === "context") {
      const parts = responsesContextParts({
        items: history,
        instructions,
        tools: tools.map(toFunctionToolDefinition),
      });
      context.emit({ type: "text_delta", delta: contextReport(parts, thresholdTokens) });
      // Neither the question nor the answer becomes part of the conversation.
      return { state: context.state, status: "completed" };
    }
    if (command?.kind === "compact") {
      await runPreCompactHooks(features.guards, "manual", command.instructions, signal);
      return this.compactNow(context, client, history, command.instructions, thresholdTokens);
    }
    if (command?.kind === "mcp") {
      // The servers and their tools, or one approved, started again or signed in to
      // (the sign-in's address is shown while the browser is open). Nothing is sent.
      context.emit({
        type: "text_delta",
        delta: await runMcpCommand(command.args, project.path, {
          signal,
          onNotice: (text) => context.emit({ type: "text_delta", delta: `${text}\n\n` }),
        }),
      });
      return { state: context.state, status: "completed" };
    }
    // A quick note (`# use pnpm here`) or `/memory`: saved or shown, and nothing is sent.
    const memory =
      command?.kind === "memory"
        ? runMemoryCommand(command.args, project.path)
        : saveMemoryShortcut(context.prompt, project.path);
    if (memory !== null) {
      context.emit({ type: "text_delta", delta: memory });
      return { state: context.state, status: "completed" };
    }
    const prepared = await features.preparePrompt(
      command?.kind === "prompt" ? command.prompt : context.prompt,
      signal,
      context.prompt,
    );
    if (prepared.blockedReason) {
      // A UserPromptSubmit hook refused the message: it is not sent.
      context.emit({ type: "text_delta", delta: prepared.blockedReason });
      return { state: context.state, status: "completed" };
    }
    const prompt = prepared.prompt;

    // With sub-agents: the Task tool, and the built-in and the user's own definitions.
    const result = await runAgentLoop(
      withSubagents(
        {
          client,
          model: thread.model,
          instructions,
          input: [...history, userItem(prompt, context.images)],
          tools,
          host,
          pendingInput: () => {
            const messages = this.inbox.take(thread.id);
            taken.push(...messages.map((message) => message.id));
            return messages.map((message) => userItem(message.text, message.images));
          },
          approval: FLIXA_APPROVAL_MODES[thread.approval],
          reasoningEffort: thread.effort,
          signal,
          beforeToolCall: features.beforeToolCall,
          afterToolCall: features.afterToolCall,
          requestApproval: features.requestApproval,
          reviewToolCall: (request) =>
            reviewCommandSafety({
              client,
              // A light model reviews; the thread's own model is the last resort.
              model: FLIXA_LIGHT_MODELS[0] ?? thread.model,
              fallbackModels: [...FLIXA_LIGHT_MODELS.slice(1), thread.model],
              command: String(request.call.input["command"] ?? ""),
              reason: request.modelReason,
              signal,
            }),
          compaction: { thresholdTokens },
          beforeCompact: features.beforeCompact,
          // A sub-agent's conversation shows inside the Task call it works for.
          onSubagentEvent: (event, taskCallId) =>
            forwardEvent(event, context, thresholdTokens, taskCallId),
          onEvent: (event) => {
            switch (event.type) {
              case "input_added":
                for (const id of taken.splice(0)) {
                  context.steered(id);
                }
                return;
              case "compaction_started":
                compactions += 1;
                context.emit({
                  type: "compaction",
                  id: `compaction-${compactions}`,
                  status: "running",
                  tokensBefore: event.tokens,
                });
                return;
              case "compacted":
                context.emit({
                  type: "compaction",
                  id: `compaction-${compactions}`,
                  status: "done",
                  tokensAfter: event.tokensAfter,
                  summary: event.summary,
                });
                // An estimate, until the next request's usage says what the summary takes.
                context.emit({
                  type: "usage",
                  contextTokens: event.tokensAfter,
                  contextWindow: thresholdTokens,
                });
                return;
              case "compaction_failed":
                // The turn goes on with the whole conversation.
                context.emit({
                  type: "compaction",
                  id: `compaction-${compactions}`,
                  status: "failed",
                  note: errorMessage(event.error),
                });
                return;
              default:
                forwardEvent(event, context, thresholdTokens);
            }
          },
        },
        project.path,
        undefined,
        features.guards,
      ),
    );

    // What the user's Stop hooks say is shown under the reply.
    const notices = result.stopReason === "completed" ? await features.finishTurn(signal) : [];
    if (notices.length > 0) {
      context.emit({ type: "text_delta", delta: `\n\n${notices.join("\n")}` });
    }

    // What the conversation holds now, by kind of content: for the context meter.
    context.emit({
      type: "usage",
      contextParts: responsesContextParts({
        items: result.items,
        instructions,
        tools: tools.map(toFunctionToolDefinition),
      }),
      contextPartsEstimated: true,
    });
    return {
      state: { ...context.state, flixaItems: context.imageRefs.dehydrate(result.items) },
      status: result.stopReason === "cancelled" ? "cancelled" : "completed",
    };
  }

  /** `/compact`: summarize the whole conversation now, whatever its size. */
  private async compactNow(
    context: RunContext,
    client: ResponsesClientConfig,
    history: readonly unknown[],
    instructions: string,
    thresholdTokens: number,
  ): Promise<RunOutcome> {
    if (history.length < 2) {
      context.emit({ type: "text_delta", delta: "There is nothing to compact yet." });
      return { state: context.state, status: "completed" };
    }
    const { thread, signal } = context;
    const id = "compaction-1";
    context.emit({
      type: "compaction",
      id,
      status: "running",
      tokensBefore: estimateTokens(history),
    });
    try {
      const compacted = await compactOnRequest({
        items: history,
        generate: createResponsesSummarizer({ client, model: thread.model, signal }),
        instructions,
        maxTranscriptChars: Math.max(MAX_TRANSCRIPT_CHARS, thresholdTokens * 2),
      });
      context.emit({
        type: "compaction",
        id,
        status: "done",
        tokensAfter: compacted.tokensAfter,
        summary: compacted.summary,
      });
      context.emit({
        type: "usage",
        contextTokens: compacted.tokensAfter,
        contextWindow: thresholdTokens,
      });
      return {
        state: { ...context.state, flixaItems: context.imageRefs.dehydrate(compacted.items) },
        status: "completed",
      };
    } catch (error) {
      if (signal.aborted) {
        return { state: context.state, status: "cancelled" };
      }
      // The conversation stays as it was.
      context.emit({ type: "compaction", id, status: "failed", note: errorMessage(error) });
      throw error;
    }
  }

  /** The commands of Flixa's agent, and the user's own prompt templates for the project. */
  async listCommands(context?: { projectPath?: string }): Promise<AgentCommand[]> {
    return listAgentCommands(loadCustomCommands(context?.projectPath), { compacts: true });
  }

  connect(host: ProviderHost): void {
    this.shells.onChange = (threadId, tasks) => host.backgroundTasksChanged(threadId, tasks);
  }

  /** The loop takes the message after the step it is in. */
  async steer(threadId: string, message: SteerMessage): Promise<void> {
    this.inbox.add(threadId, message);
  }

  async stopBackgroundTask(threadId: string, taskId: string): Promise<void> {
    this.shells.stop(threadId, taskId);
  }

  forgetThread(threadId: string): void {
    this.shells.forget(threadId);
  }

  dispose(): void {
    this.shells.dispose();
  }
}

/** A user message as a Responses input item, with its images inline. */
function userItem(text: string, images: readonly RunImage[]): Record<string, unknown> {
  return {
    role: "user",
    content:
      images.length === 0
        ? text
        : [
            ...(text ? [{ type: "input_text", text }] : []),
            ...images.map((image) => ({ type: "input_image", image_url: toDataUrl(image) })),
          ],
  };
}

/**
 * `compactAt`: where the conversation is summarized, which is what its context holds.
 * With `parentCallId`, the event is of the sub-agent that works for that `Task` call: its
 * text and tool calls go into the call, and its usage is not the thread's.
 */
function forwardEvent(
  event: AgentEvent,
  context: RunContext,
  compactAt: number,
  parentCallId?: string,
): void {
  const inSubagent = parentCallId ? { parentCallId } : {};
  switch (event.type) {
    case "text_delta":
      context.emit({ type: "text_delta", delta: event.delta, ...inSubagent });
      return;
    case "reasoning_delta":
      context.emit({ type: "reasoning_delta", delta: event.delta, ...inSubagent });
      return;
    case "tool_call_streaming":
      context.emit({
        type: "tool_started",
        callId: event.callId,
        name: event.name,
        title: event.title,
        writing: true,
        ...inSubagent,
      });
      return;
    case "tool_call_started": {
      const full = toolInputText(event.call.name, event.call.input);
      context.emit({
        type: "tool_started",
        callId: event.call.callId,
        name: event.call.name,
        title: event.call.title === event.call.name ? event.call.summary : event.call.title,
        ...(full === undefined ? {} : { input: full }),
        ...inSubagent,
      });
      return;
    }
    case "safety_review_finished":
      if (!event.review.safe) {
        context.emit({
          type: "tool_output",
          callId: event.call.callId,
          output: `Safety review: ${event.review.reason}`,
        });
      }
      return;
    case "tool_output":
      context.emit({ type: "tool_output", callId: event.call.callId, output: event.output });
      return;
    case "tool_call_finished":
      context.emit({
        type: "tool_finished",
        callId: event.call.callId,
        status: event.denied ? "denied" : event.result.ok ? "done" : "failed",
        output: event.result.displayOutput ?? event.result.output,
        note: event.denialReason,
      });
      return;
    case "usage":
      if (parentCallId) {
        return;
      }
      context.emit({
        type: "usage",
        inputTokens: event.usage.input_tokens,
        outputTokens: event.usage.output_tokens,
        // The reply is part of the next request.
        contextTokens:
          event.usage.input_tokens === undefined
            ? undefined
            : event.usage.input_tokens + (event.usage.output_tokens ?? 0),
        // The conversation is summarized at this size, whatever the model's window.
        contextWindow: compactAt,
      });
      return;
    default:
      return;
  }
}

function describeLoginFailure(
  outcome: Exclude<Awaited<ReturnType<typeof waitForDeviceAuth>>, { status: "approved" }>,
): string {
  switch (outcome.status) {
    case "api_key_unavailable":
    case "api_key_limit_reached":
      return describeDeviceAuthKeyProblem(outcome);
    case "invalid_code":
      return "The sign-in code was not accepted. Try again.";
    case "expired":
    case "timed_out":
      return "The sign-in code expired. Try again.";
    case "cancelled":
      return "Sign-in was cancelled.";
    case "error":
      return outcome.error instanceof Error ? outcome.error.message : "Sign-in failed.";
  }
}
