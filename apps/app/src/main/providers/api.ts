import { tm } from "../messages";
import { approvalKey } from "./approval-key";
import { createAnthropic } from "@ai-sdk/anthropic";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createOpenAI } from "@ai-sdk/openai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import {
  CORE_TOOLS,
  createAskUserQuestionTool,
  DEFAULT_MAX_AGENT_STEPS,
  contextReport,
  createDeniedToolResult,
  listAgentCommands,
  needsApproval,
  resolveAgentCommand,
  runTool,
  summarizeToolCall,
  type AgentTool,
  type AgentToolCall,
  type ApprovalMode,
  type ToolHost,
  type ToolResult,
} from "@deniai/flixa-core";
import {
  createCommandSandbox,
  createNodeToolHost,
  createTaskTool,
  findSubagent,
  formatSubagentListForPrompt,
  loadAgentFeatures,
  loadCustomCommands,
  loadSubagents,
  resolveSubagentTools,
  runMcpCommand,
  runMemoryCommand,
  runSubagentStopHooks,
  saveMemoryShortcut,
  withMcpServers,
  type AgentFeatures,
} from "@deniai/flixa-core/node";
import {
  generateText,
  jsonSchema,
  streamText,
  tool,
  type LanguageModel,
  type ModelMessage,
} from "ai";
import {
  BUILTIN_PROVIDER_LABELS,
  effortKey,
  type AgentCommand,
  type ApiProviderId,
  type ExtraProviderId,
  type ModelOption,
  type ProviderStatus,
} from "../../shared/types";
import type { RunImage } from "../attachments";
import { buildAgentInstructions } from "../prompts";
import type { Secrets } from "../secrets";
import { FLIXA_APPROVAL_MODES } from "./approval";
import { modelMessagesContextParts } from "./context-parts";
import { detectReasoning } from "./reasoning";
import { ThreadShells } from "./shells";
import { SteerInbox } from "./steer";
import { toolInputText } from "./tool-input";
import { cleanTitle, pickLightModel, TITLE_INSTRUCTIONS, titleRequest } from "../titles";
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

const MAX_OUTPUT_TOKENS = 32_000;
/** Room for a title, and for the thinking a reasoning model does before it. */
const TITLE_MAX_OUTPUT_TOKENS = 2_000;
const MODELS_TIMEOUT_MS = 15_000;

interface ApiProviderSpec {
  /** Environment variables read when no key is saved. */
  envKeys: readonly string[];
  /** The key may be empty (local servers). */
  keyOptional?: boolean;
  /** Shown while not configured. */
  setupHint: string;
  createModel(options: { apiKey: string; baseUrl: string; model: string }): LanguageModel;
  /** Returns null when the list cannot be loaded. */
  fetchModels(options: { apiKey: string; baseUrl: string }): Promise<ListedModel[] | null>;
  fallbackModels: readonly ModelOption[];
  /** Reasoning efforts offered for the provider's models that reason. */
  efforts: readonly ReasoningEffort[];
  /**
   * What the provider's light models are called, best first (`pickLightModel`); they write
   * thread titles. Without it, or with none listed, the thread's own model does.
   */
  lightModels?: readonly RegExp[];
}

/** A model, and whether the provider's list says it reasons (undefined: it does not say). */
type ListedModel = ModelOption & { reasoning?: boolean };

type ReasoningEffort = "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

function isReasoningEffort(value: string | undefined): value is ReasoningEffort {
  return (
    value !== undefined &&
    ["none", "minimal", "low", "medium", "high", "xhigh", "max"].includes(value)
  );
}

async function getJson(url: string, headers: Record<string, string>): Promise<unknown> {
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(MODELS_TIMEOUT_MS) });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }
  return response.json();
}

/**
 * `{ data: [{ id, name? | display_name? }] }`, the shape OpenAI-style APIs return. The
 * context window is read where the list has it (`context_length`, `max_input_tokens`).
 */
function parseModelList(
  provider: ApiProviderId,
  payload: unknown,
  labelKeys: readonly string[] = [],
): ListedModel[] {
  const data = isRecord(payload) && Array.isArray(payload["data"]) ? payload["data"] : [];
  return data.flatMap((entry) => {
    if (!isRecord(entry) || typeof entry["id"] !== "string") {
      return [];
    }
    const label = labelKeys
      .map((key) => entry[key])
      .find((value): value is string => typeof value === "string" && value.length > 0);
    const contextWindow = positiveNumber(entry["context_length"] ?? entry["max_input_tokens"]);
    return [
      {
        id: entry["id"],
        label: label ?? entry["id"],
        reasoning: detectReasoning(provider, entry["id"], entry),
        ...(contextWindow === undefined ? {} : { contextWindow }),
      },
    ];
  });
}

/** A token limit from a model list; undefined when the list gives none. */
function positiveNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

const SPECS: Readonly<Record<ApiProviderId, ApiProviderSpec>> = {
  anthropic: {
    envKeys: ["ANTHROPIC_API_KEY"],
    get setupHint() {
      return tm("anthropicSetup");
    },
    createModel: ({ apiKey, model }) => createAnthropic({ apiKey })(model),
    fetchModels: async ({ apiKey }) =>
      parseModelList(
        "anthropic",
        await getJson("https://api.anthropic.com/v1/models?limit=100", {
          "x-api-key": apiKey,
          "anthropic-version": "2023-06-01",
        }),
        ["display_name"],
      ),
    fallbackModels: [
      { id: "claude-opus-5-6", label: "Claude Opus 5.6" },
      { id: "claude-sonnet-5-6", label: "Claude Sonnet 5.6" },
      { id: "claude-opus-5-5", label: "Claude Opus 5.5" },
      { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5" },
      { id: "claude-haiku-5-5", label: "Claude Haiku 5.5" },
    ],
    efforts: ["low", "medium", "high", "xhigh", "max"],
    lightModels: [/haiku/],
  },
  openai: {
    envKeys: ["OPENAI_API_KEY"],
    get setupHint() {
      return tm("openaiSetup");
    },
    createModel: ({ apiKey, model }) => createOpenAI({ apiKey }).responses(model),
    fetchModels: async ({ apiKey }) =>
      parseModelList(
        "openai",
        await getJson("https://api.openai.com/v1/models", { authorization: `Bearer ${apiKey}` }),
      )
        // The list also holds embedding, audio, and image models.
        .filter(
          (model) =>
            /^(gpt-|o\d|codex)/.test(model.id) &&
            !/(audio|realtime|image|tts|transcribe|search)/.test(model.id),
        )
        .toSorted((a, b) => b.id.localeCompare(a.id)),
    fallbackModels: [{ id: "gpt-5", label: "gpt-5" }],
    efforts: ["minimal", "low", "medium", "high", "xhigh"],
    lightModels: [/luna/, /nano/, /mini/],
  },
  google: {
    envKeys: ["GEMINI_API_KEY", "GOOGLE_GENERATIVE_AI_API_KEY", "GOOGLE_API_KEY"],
    get setupHint() {
      return tm("googleSetup");
    },
    createModel: ({ apiKey, model }) => createGoogleGenerativeAI({ apiKey })(model),
    fetchModels: async ({ apiKey }) => {
      const payload = await getJson(
        "https://generativelanguage.googleapis.com/v1beta/models?pageSize=200",
        { "x-goog-api-key": apiKey },
      );
      const models = isRecord(payload) && Array.isArray(payload["models"]) ? payload["models"] : [];
      return models.flatMap((entry) => {
        if (
          !isRecord(entry) ||
          typeof entry["name"] !== "string" ||
          !Array.isArray(entry["supportedGenerationMethods"]) ||
          !entry["supportedGenerationMethods"].includes("generateContent") ||
          !entry["name"].startsWith("models/gemini")
        ) {
          return [];
        }
        const id = entry["name"].slice("models/".length);
        const label = typeof entry["displayName"] === "string" ? entry["displayName"] : id;
        const contextWindow = positiveNumber(entry["inputTokenLimit"]);
        return [
          {
            id,
            label,
            reasoning: detectReasoning("google", id, entry),
            ...(contextWindow === undefined ? {} : { contextWindow }),
          },
        ];
      });
    },
    fallbackModels: [{ id: "gemini-2.5-pro", label: "Gemini 2.5 Pro" }],
    efforts: ["minimal", "low", "medium", "high"],
    lightModels: [/flash-lite/, /flash/],
  },
  openrouter: {
    envKeys: ["OPENROUTER_API_KEY"],
    get setupHint() {
      return tm("openrouterSetup");
    },
    createModel: ({ apiKey, model }) =>
      createOpenAICompatible({
        name: "openrouter",
        baseURL: "https://openrouter.ai/api/v1",
        apiKey,
      })(model),
    fetchModels: async () =>
      parseModelList("openrouter", await getJson("https://openrouter.ai/api/v1/models", {}), [
        "name",
      ]),
    fallbackModels: [{ id: "openrouter/auto", label: "Auto" }],
    efforts: ["low", "medium", "high"],
  },
  "openai-compatible": {
    envKeys: [],
    keyOptional: true,
    get setupHint() {
      return tm("compatibleSetup");
    },
    createModel: ({ apiKey, baseUrl, model }) =>
      createOpenAICompatible({
        name: "openai-compatible",
        baseURL: baseUrl,
        ...(apiKey ? { apiKey } : {}),
      })(model),
    fetchModels: async ({ apiKey, baseUrl }) =>
      parseModelList(
        "openai-compatible",
        await getJson(
          `${baseUrl.replace(/\/+$/, "")}/models`,
          apiKey ? { authorization: `Bearer ${apiKey}` } : {},
        ),
      ),
    fallbackModels: [],
    efforts: ["low", "medium", "high"],
  },
};

/** The agent's tools as the AI SDK takes them; this app runs them itself. */
function aiTools(tools: readonly AgentTool[]) {
  return Object.fromEntries(
    tools.map((agentTool) => [
      agentTool.name,
      tool({
        description: agentTool.description,
        inputSchema: jsonSchema(agentTool.parameters as never),
      }),
    ]),
  );
}

/** A user message with its images inline. */
function userMessage(text: string, images: readonly RunImage[]): ModelMessage {
  return {
    role: "user",
    content:
      images.length === 0
        ? text
        : [
            ...(text ? [{ type: "text" as const, text }] : []),
            ...images.map((image) => ({
              type: "image" as const,
              image: image.base64,
              mediaType: image.mediaType,
            })),
          ],
  };
}

/**
 * A model API used with the user's own key (or a local OpenAI-compatible server). Runs the
 * same tools and approval policy as the Flixa provider; the model is called directly
 * through the AI SDK, so the only traffic is to that provider's API.
 */
export class ApiProvider implements Provider {
  readonly kind = "api" as const;
  readonly id: ApiProviderId | ExtraProviderId;
  label: string;
  private readonly spec: ApiProviderSpec;
  private readonly shells = new ThreadShells();
  private readonly inbox = new SteerInbox();

  constructor(
    /** Which API this is; it is `id` unless the provider was added again. */
    private readonly base: ApiProviderId,
    private readonly secrets: Secrets,
    private readonly baseUrl: () => Promise<string>,
    /** The user's own answers to "does this model reason?", keyed by `effortKey`. */
    private readonly reasoningOverrides: () => Promise<
      Partial<Record<string, boolean>>
    > = async () => ({}),
    /** A provider added again: its own id and name, and with them its own key. */
    identity: { id?: ExtraProviderId; label?: string } = {},
  ) {
    this.id = identity.id ?? base;
    this.label = identity.label ?? BUILTIN_PROVIDER_LABELS[base];
    this.spec = SPECS[base];
  }

  private async apiKey(): Promise<string> {
    const saved = await this.secrets.get(`apiKey:${this.id}`);
    if (saved) {
      return saved;
    }
    // A key in the app's environment belongs to the first provider. One added again is for
    // another key, and has none until it is given its own.
    if (this.id !== this.base) {
      return "";
    }
    for (const name of this.spec.envKeys) {
      const value = process.env[name]?.trim();
      if (value) {
        return value;
      }
    }
    return "";
  }

  async status(): Promise<ProviderStatus> {
    if (this.base === "openai-compatible") {
      const baseUrl = (await this.baseUrl()).trim();
      return baseUrl
        ? { state: "ready", detail: tm("server", { url: baseUrl }) }
        : { state: "signed_out", detail: this.spec.setupHint };
    }
    return (await this.apiKey())
      ? { state: "ready" }
      : { state: "signed_out", detail: this.spec.setupHint };
  }

  /**
   * A model gets the effort control only when it reasons: the user's own answer first,
   * then the provider's list or the model's id. A model nothing is known about gets none,
   * since a model without reasoning may reject an effort.
   */
  /** The commands of Flixa's agent, and the user's own prompt templates for the project. */
  async listCommands(context?: { projectPath?: string }): Promise<AgentCommand[]> {
    return listAgentCommands(loadCustomCommands(context?.projectPath), { compacts: false });
  }

  async listModels(): Promise<ModelOption[]> {
    const overrides = await this.reasoningOverrides();
    const efforts = [...this.spec.efforts];
    const defaultEffort = efforts.includes("medium") ? "medium" : efforts[0];
    return (await this.loadModels()).map(({ reasoning, ...model }) => {
      const reasons =
        overrides[effortKey(this.id, model.id)] ??
        reasoning ??
        detectReasoning(this.base, model.id) ??
        false;
      return reasons ? { ...model, efforts, defaultEffort } : model;
    });
  }

  private async loadModels(): Promise<ListedModel[]> {
    const apiKey = await this.apiKey();
    if (!apiKey && !this.spec.keyOptional && this.base !== "openrouter") {
      return [...this.spec.fallbackModels];
    }
    try {
      const models = await this.spec.fetchModels({ apiKey, baseUrl: await this.baseUrl() });
      return models && models.length > 0 ? models : [...this.spec.fallbackModels];
    } catch {
      return [...this.spec.fallbackModels];
    }
  }

  /**
   * One request to the provider's light model, then to the thread's own model when that
   * fails or the provider has no known light model (OpenRouter, your own server).
   */
  async generateTitle(request: TitleRequest): Promise<string | null> {
    const apiKey = await this.apiKey();
    if (!apiKey && !this.spec.keyOptional) {
      return null;
    }
    const baseUrl = await this.baseUrl();
    const light = this.spec.lightModels
      ? pickLightModel(
          this.spec.lightModels,
          (await this.loadModels()).map((model) => model.id),
        )
      : null;
    for (const model of new Set([...(light ? [light] : []), request.model])) {
      try {
        const result = await generateText({
          model: this.spec.createModel({ apiKey, baseUrl, model }),
          system: TITLE_INSTRUCTIONS,
          prompt: titleRequest(request.prompt),
          maxOutputTokens: TITLE_MAX_OUTPUT_TOKENS,
          abortSignal: request.signal,
          maxRetries: 0,
        });
        const title = cleanTitle(result.text);
        if (title) {
          return title;
        }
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

  private async turn(context: RunContext): Promise<RunOutcome> {
    const apiKey = await this.apiKey();
    if (!apiKey && !this.spec.keyOptional) {
      throw new Error(this.spec.setupHint);
    }
    const { thread, project, signal } = context;
    const model = this.spec.createModel({
      apiKey,
      baseUrl: await this.baseUrl(),
      model: thread.model,
    });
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
    // What the user set up for the agent in this workspace, as in every Flixa client:
    // skills, permission rules, hooks, and MCP servers.
    const features = await withMcpServers(
      loadAgentFeatures(project.path, {
        sessionId: thread.id,
        // A thread with a conversation is one taken up again (after a restart of the app).
        resumed: (context.state.apiMessages ?? []).length > 0,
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
    const mode = FLIXA_APPROVAL_MODES[thread.approval];
    const ownTools = [
      ...CORE_TOOLS,
      ...this.shells.tools(thread.id),
      ...features.tools,
      // The agent's questions show with the tool call that asks them.
      ...(context.askUser
        ? [
            createAskUserQuestionTool(async (questions, call) =>
              call.callId ? ((await context.askUser?.(call.callId, questions)) ?? null) : null,
            ),
          ]
        : []),
    ];
    const subagents = loadSubagents(project.path);
    const system = [
      await buildAgentInstructions(project.path, project.extraPaths, context.prompt),
      ...features.promptBlocks,
      formatSubagentListForPrompt(subagents),
    ].join("\n\n");
    // Sub-agents: a task runs as a model loop of its own, with the tools its definition
    // allows, the same rules and approvals, and only its report comes back.
    const agentTools: AgentTool[] = [
      ...ownTools,
      createTaskTool(async (request, taskSignal) => {
        const definition = findSubagent(subagents, request.subagentType);
        if (!definition) {
          throw new Error(
            `Unknown subagent type "${request.subagentType}". Available: ${subagents
              .map((candidate) => candidate.name)
              .join(", ")}`,
          );
        }
        const allowed = new Set(
          resolveSubagentTools(
            definition,
            ownTools.map((tool) => tool.name),
          ),
        );
        // Its conversation shows inside the Task call it works for.
        const parentCallId = request.callId;
        const report = await runSubagent({
          model,
          system: [definition.systemPrompt, system].join("\n\n"),
          prompt: request.prompt,
          tools: ownTools.filter((tool) => allowed.has(tool.name)),
          effort: thread.effort,
          signal: taskSignal ?? signal,
          emit: (event) => context.emit({ ...event, ...(parentCallId ? { parentCallId } : {}) }),
          execute: (call, input, tools) =>
            executeTool(call, input, { mode, context, host, tools, features, parentCallId }),
        });
        return runSubagentStopHooks(features.guards, definition.name, report, taskSignal ?? signal);
      }),
    ];
    const tools = aiTools(agentTools);

    // Saved messages hold references to attached images; the API gets them inline.
    const history = await context.imageRefs.hydrate(
      (context.state.apiMessages ?? []) as ModelMessage[],
      "base64",
    );
    // A slash command: the app answers it, or the model gets the prompt it stands for.
    // These providers do not summarize a conversation, so there is no `/compact`.
    const command = resolveAgentCommand(context.prompt, loadCustomCommands(project.path), {
      compacts: false,
    });
    if (command?.kind === "context") {
      const parts = modelMessagesContextParts({
        messages: history,
        system,
        tools: agentTools.map(({ name, description, parameters }) => ({
          name,
          description,
          parameters,
        })),
      });
      context.emit({ type: "text_delta", delta: contextReport(parts) });
      // Neither the question nor the answer becomes part of the conversation.
      return { state: context.state, status: "completed" };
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
    let messages: ModelMessage[] = [...history, userMessage(prompt, context.images)];
    const outcome = (status: RunOutcome["status"]): RunOutcome => {
      // What the conversation holds now, by kind of content: for the context meter.
      context.emit({
        type: "usage",
        contextParts: modelMessagesContextParts({
          messages,
          system,
          tools: agentTools.map(({ name, description, parameters }) => ({
            name,
            description,
            parameters,
          })),
        }),
        contextPartsEstimated: true,
      });
      return {
        state: { ...context.state, apiMessages: context.imageRefs.dehydrate(messages) },
        status,
      };
    };
    /** Add the messages sent to this turn meanwhile. False when there were none. */
    const takeSteers = (): boolean => {
      const steers = this.inbox.take(thread.id);
      for (const steer of steers) {
        messages = [...messages, userMessage(steer.text, steer.images)];
        context.steered(steer.id);
      }
      return steers.length > 0;
    };

    for (let step = 0; step < DEFAULT_MAX_AGENT_STEPS; step += 1) {
      if (signal.aborted) {
        return outcome("cancelled");
      }

      const calls: Array<{ toolCallId: string; toolName: string; input: unknown }> = [];
      try {
        const result = streamText({
          model,
          system,
          messages,
          tools,
          toolChoice: "auto",
          maxOutputTokens: MAX_OUTPUT_TOKENS,
          // Unset leaves the provider's own default.
          ...(isReasoningEffort(thread.effort) ? { reasoning: thread.effort } : {}),
          abortSignal: signal,
          maxRetries: 2,
        });
        for await (const part of result.fullStream) {
          switch (part.type) {
            case "text-delta":
              context.emit({ type: "text_delta", delta: part.text });
              break;
            case "reasoning-delta":
              context.emit({ type: "reasoning_delta", delta: part.text });
              break;
            case "tool-input-start":
              // The model has begun to write the call; the row shows before its input is done.
              context.emit({
                type: "tool_started",
                callId: part.id,
                name: part.toolName,
                title: part.toolName,
                writing: true,
              });
              break;
            case "tool-call":
              calls.push({
                toolCallId: part.toolCallId,
                toolName: part.toolName,
                input: part.input,
              });
              break;
            case "finish-step":
              context.emit({
                type: "usage",
                inputTokens: part.usage.inputTokens,
                outputTokens: part.usage.outputTokens,
                // The reply is part of the next request.
                contextTokens:
                  part.usage.inputTokens === undefined
                    ? undefined
                    : part.usage.inputTokens + (part.usage.outputTokens ?? 0),
              });
              break;
            case "error":
              throw part.error;
            default:
              break;
          }
        }
        const response = await result.response;
        messages = [...messages, ...(response.messages as ModelMessage[])];
      } catch (error) {
        if (signal.aborted) {
          return outcome("cancelled");
        }
        throw new Error(errorMessage(error), { cause: error });
      }

      if (calls.length === 0) {
        // A message sent while the model wrote its answer is answered in the same turn.
        if (takeSteers()) {
          continue;
        }
        // What the user's Stop hooks say is shown under the reply.
        const notices = await features.finishTurn(signal);
        if (notices.length > 0) {
          context.emit({ type: "text_delta", delta: `\n\n${notices.join("\n")}` });
        }
        return outcome("completed");
      }

      for (const call of calls) {
        const input = isRecord(call.input) ? call.input : {};
        const result = signal.aborted
          ? createDeniedToolResult(call.toolName, "", "The run was stopped.")
          : await executeTool(call, input, {
              mode,
              context,
              host,
              tools: agentTools,
              features,
            });
        messages = [
          ...messages,
          {
            role: "tool",
            content: [
              {
                type: "tool-result",
                toolCallId: call.toolCallId,
                toolName: call.toolName,
                output: { type: "text", value: result.output },
              },
            ],
          },
        ];
      }
      takeSteers();
    }
    return outcome("completed");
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

/**
 * A sub-agent's turn: a conversation that holds only its task, run to its last answer.
 * Its tool calls go through `execute` (under the user's rules and approvals) and what it
 * writes goes to `emit`, so both show in the thread; its last text is the report.
 */
async function runSubagent(options: {
  model: LanguageModel;
  system: string;
  prompt: string;
  tools: readonly AgentTool[];
  effort: string | undefined;
  signal: AbortSignal;
  emit: (event: { type: "text_delta" | "reasoning_delta"; delta: string }) => void;
  execute: (
    call: { toolCallId: string; toolName: string },
    input: Record<string, unknown>,
    tools: readonly AgentTool[],
  ) => Promise<ToolResult>;
}): Promise<string> {
  let messages: ModelMessage[] = [{ role: "user", content: options.prompt }];
  let report = "";
  for (let step = 0; step < DEFAULT_MAX_AGENT_STEPS; step += 1) {
    if (options.signal.aborted) {
      throw new Error("The run was stopped.");
    }
    const result = streamText({
      model: options.model,
      system: options.system,
      messages,
      tools: aiTools(options.tools),
      toolChoice: "auto",
      maxOutputTokens: MAX_OUTPUT_TOKENS,
      ...(isReasoningEffort(options.effort) ? { reasoning: options.effort } : {}),
      abortSignal: options.signal,
      maxRetries: 2,
    });
    for await (const part of result.fullStream) {
      if (part.type === "text-delta") {
        options.emit({ type: "text_delta", delta: part.text });
      } else if (part.type === "reasoning-delta") {
        options.emit({ type: "reasoning_delta", delta: part.text });
      } else if (part.type === "error") {
        throw part.error;
      }
    }
    report = await result.text;
    const calls = await result.toolCalls;
    messages = [...messages, ...((await result.response).messages as ModelMessage[])];
    if (calls.length === 0) {
      return report;
    }
    for (const call of calls) {
      const output = await options.execute(
        call,
        isRecord(call.input) ? call.input : {},
        options.tools,
      );
      messages = [
        ...messages,
        {
          role: "tool",
          content: [
            {
              type: "tool-result",
              toolCallId: call.toolCallId,
              toolName: call.toolName,
              output: { type: "text", value: output.output },
            },
          ],
        },
      ];
    }
  }
  return report;
}

async function executeTool(
  call: { toolCallId: string; toolName: string },
  input: Record<string, unknown>,
  {
    mode,
    context,
    host,
    tools,
    features,
    parentCallId,
  }: {
    mode: ApprovalMode;
    context: RunContext;
    host: ToolHost;
    tools: readonly AgentTool[];
    features: AgentFeatures;
    /** The `Task` call of the sub-agent that makes this call. */
    parentCallId?: string;
  },
): Promise<ToolResult> {
  const { toolCallId: callId, toolName: name } = call;
  const coreTool = tools.find((candidate) => candidate.name === name);
  const summary = summarizeToolCall(name, JSON.stringify(input));
  const title = coreTool?.title?.(input) ?? summary;
  const full = toolInputText(name, input);
  context.emit({
    type: "tool_started",
    callId,
    name,
    title,
    ...(full === undefined ? {} : { input: full }),
    ...(parentCallId ? { parentCallId } : {}),
  });

  const finish = (result: ToolResult, denied: boolean, note?: string): ToolResult => {
    context.emit({
      type: "tool_finished",
      callId,
      status: denied ? "denied" : result.ok ? "done" : "failed",
      output: result.displayOutput ?? result.output,
      note,
    });
    return result;
  };

  if (!coreTool) {
    const reason = `Unknown tool ${name}.`;
    return finish(createDeniedToolResult(name, summary, reason), true, reason);
  }

  // The call as the user's rules and hooks see it, in the shape core's loop gives them.
  const agentCall: AgentToolCall = {
    callId,
    name,
    argumentsText: JSON.stringify(input),
    input,
    tool: coreTool,
    category: coreTool.category,
    summary,
    title,
  };
  const stopped = await features.beforeToolCall(agentCall, context.signal);
  if (stopped) {
    return finish(createDeniedToolResult(name, summary, stopped), true, stopped);
  }

  const decision = needsApproval(coreTool, input, mode);
  if (decision.action === "deny") {
    return finish(createDeniedToolResult(name, summary, decision.reason), true, decision.reason);
  }
  // No AI reviewer here: a "review" decision asks the user instead.
  if (decision.action === "ask" || decision.action === "review") {
    const modelReason = typeof input["reason"] === "string" ? input["reason"] : undefined;
    const approved = await features.requestApproval({
      call: agentCall,
      reason: decision.reason,
      modelReason,
    });
    if (!approved) {
      const reason = "The user denied this tool call.";
      return finish(createDeniedToolResult(name, summary, reason), true, reason);
    }
  }

  try {
    const result = await runTool(
      coreTool,
      input,
      {
        host,
        signal: context.signal,
        callId,
        onOutput: (output) => context.emit({ type: "tool_output", callId, output }),
      },
      summary,
    );
    // What the user's PostToolUse hooks say goes to the model with the tool's output.
    const feedback = await features.afterToolCall(agentCall, result, context.signal);
    return finish(feedback ? { ...result, output: `${result.output}${feedback}` } : result, false);
  } catch (error) {
    const reason = context.signal.aborted ? "The run was stopped." : errorMessage(error);
    return finish(createDeniedToolResult(name, summary, reason), true, reason);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
