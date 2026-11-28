import type { ContextPart, MessageUsage, ModelOption, Thread } from "../../shared/types";

/** How full the model's context is in a thread. */
export interface ThreadContext {
  /** Tokens the conversation takes after the latest model call. */
  tokens: number;
  /** How many fit; undefined when neither the provider nor its model list says. */
  limit?: number;
  /** 0-100; undefined without a limit. */
  percent?: number;
  /**
   * What the context is made of, as of the last turn that said. Estimated parts are scaled
   * to `tokens`; an agent's own counts are as it gave them.
   */
  parts?: ContextPart[];
  /** The parts are shares estimated from the conversation's text. */
  partsEstimated?: boolean;
}

/** Estimated parts as shares of the real total: their sum is `tokens`. */
function scaleParts(parts: readonly ContextPart[], tokens: number): ContextPart[] {
  const sum = parts.reduce((total, part) => total + part.tokens, 0);
  return sum > 0
    ? parts.map((part) => ({ ...part, tokens: Math.round((part.tokens * tokens) / sum) }))
    : [...parts];
}

/**
 * What the thread's conversation takes in its model's context, from the latest reply that
 * reported it. Null until the provider reports one, and after the thread changed provider:
 * the new one starts from the conversation's text, which nothing has counted yet.
 *
 * The limit is the smallest one known: the provider's report (for Flixa the size at which
 * it summarizes the conversation) and the context window in the model list.
 */
export function threadContext(
  thread: Pick<Thread, "provider" | "model" | "messages">,
  model: Pick<ModelOption, "contextWindow"> | undefined,
): ThreadContext | null {
  let tokens: number | undefined;
  let reported: number | undefined;
  let breakdown: Pick<MessageUsage, "contextParts" | "contextPartsEstimated"> | undefined;
  for (let index = thread.messages.length - 1; index >= 0; index -= 1) {
    const message = thread.messages[index];
    if (message?.role !== "assistant") {
      continue;
    }
    if (message.provider !== thread.provider) {
      break;
    }
    tokens ??= message.usage?.contextTokens;
    if (!breakdown && message.usage?.contextParts?.length) {
      breakdown = message.usage;
    }
    // A window belongs to the model that reported it.
    if (message.model === thread.model) {
      reported ??= message.usage?.contextWindow;
    }
    if (tokens !== undefined && reported !== undefined && breakdown) {
      break;
    }
  }
  if (tokens === undefined) {
    return null;
  }
  const parts = breakdown?.contextParts
    ? {
        parts: breakdown.contextPartsEstimated
          ? scaleParts(breakdown.contextParts, tokens)
          : breakdown.contextParts,
        ...(breakdown.contextPartsEstimated ? { partsEstimated: true } : {}),
      }
    : {};
  const limits = [reported, model?.contextWindow].filter(
    (value): value is number => value !== undefined && value > 0,
  );
  if (limits.length === 0) {
    return { tokens, ...parts };
  }
  const limit = Math.min(...limits);
  return {
    tokens,
    limit,
    percent: Math.max(0, Math.min(100, (tokens / limit) * 100)),
    ...parts,
  };
}
