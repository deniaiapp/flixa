import {
  createClientHeaders,
  fetchDeniUsage,
  fetchFlixaModels,
  getUsageSummary,
  initiateDeviceAuth,
  waitForDeviceAuth,
  describeDeviceAuthKeyProblem,
  usageUnitsToUsd,
} from "@deniai/flixa-api-client";
import {
  CORE_TOOLS,
  createResponse,
  DEFAULT_COMPACT_TOKEN_THRESHOLD,
  reviewCommandSafety,
  runAgentLoop,
  type AgentEvent,
  type ResponsesClientConfig,
} from "@deniai/flixa-core";
import { createNodeToolHost } from "@deniai/flixa-core/node";
import type { FlixaLoginEvent, FlixaUsage, ModelOption, ProviderStatus } from "../../shared/types";
import { buildAgentInstructions } from "../prompts";
import type { Secrets } from "../secrets";
import { FLIXA_APPROVAL_MODES } from "./approval";
import { toDataUrl, type RunImage } from "../attachments";
import { cleanTitle, TITLE_INSTRUCTIONS, titleRequest } from "../titles";
import { ThreadShells } from "./shells";
import { SteerInbox } from "./steer";
import type {
  Provider,
  ProviderHost,
  RunContext,
  RunOutcome,
  SteerMessage,
  TitleRequest,
} from "./types";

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
  readonly label = "Deni AI Flixa";
  readonly kind = "flixa" as const;
  private login: AbortController | null = null;
  private readonly shells = new ThreadShells();
  private readonly inbox = new SteerInbox();

  constructor(
    private readonly secrets: Secrets,
    private readonly version: string,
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
      : { state: "signed_out", detail: "Sign in with your Deni AI account." };
  }

  async listModels(): Promise<ModelOption[]> {
    const models = await fetchFlixaModels({
      apiKey: (await this.apiKey()) ?? undefined,
      headers: this.headers(),
    });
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
    });
    // Saved items hold references to attached images; the API gets them inline.
    const history = await context.imageRefs.hydrate(context.state.flixaItems ?? [], "dataUrl");
    /** Messages the loop took from the inbox, until it reports them in the conversation. */
    const taken: string[] = [];

    const result = await runAgentLoop({
      client,
      model: thread.model,
      instructions: await buildAgentInstructions(project.path, project.extraPaths),
      input: [...history, userItem(context.prompt, context.images)],
      tools: [...CORE_TOOLS, ...this.shells.tools(thread.id)],
      host,
      pendingInput: () => {
        const messages = this.inbox.take(thread.id);
        taken.push(...messages.map((message) => message.id));
        return messages.map((message) => userItem(message.text, message.images));
      },
      approval: FLIXA_APPROVAL_MODES[thread.approval],
      reasoningEffort: thread.effort,
      signal,
      requestApproval: (request) =>
        context.requestApproval(request.call.callId, request.modelReason ?? request.reason),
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
      compaction: { thresholdTokens: DEFAULT_COMPACT_TOKEN_THRESHOLD },
      onEvent: (event) => {
        if (event.type === "input_added") {
          for (const id of taken.splice(0)) {
            context.steered(id);
          }
          return;
        }
        forwardEvent(event, context);
      },
    });

    return {
      state: { ...context.state, flixaItems: context.imageRefs.dehydrate(result.items) },
      status: result.stopReason === "cancelled" ? "cancelled" : "completed",
    };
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

function forwardEvent(event: AgentEvent, context: RunContext): void {
  switch (event.type) {
    case "text_delta":
      context.emit({ type: "text_delta", delta: event.delta });
      return;
    case "reasoning_delta":
      context.emit({ type: "reasoning_delta", delta: event.delta });
      return;
    case "tool_call_streaming":
      context.emit({
        type: "tool_started",
        callId: event.callId,
        name: event.name,
        title: event.title,
        writing: true,
      });
      return;
    case "tool_call_started":
      context.emit({
        type: "tool_started",
        callId: event.call.callId,
        name: event.call.name,
        title: event.call.title === event.call.name ? event.call.summary : event.call.title,
      });
      return;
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
      context.emit({
        type: "usage",
        inputTokens: event.usage.input_tokens,
        outputTokens: event.usage.output_tokens,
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
