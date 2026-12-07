import type { AssistantMessage, AssistantPart, RunEvent, ToolPart } from "./types";

function appendText(
  parts: AssistantPart[],
  type: "text" | "reasoning",
  delta: string,
): AssistantPart[] {
  const last = parts.at(-1);
  if (last && last.type === type) {
    return [...parts.slice(0, -1), { ...last, text: last.text + delta }];
  }
  return [...parts, { type, text: delta }];
}

function updateTool(
  parts: AssistantPart[],
  callId: string,
  update: (part: ToolPart) => ToolPart,
): AssistantPart[] {
  return parts.map((part) =>
    part.type === "tool" && part.callId === callId ? update(part) : part,
  );
}

/**
 * Apply one run event to the streaming assistant message. The main process and the
 * renderer both use this, so the saved thread and the UI never disagree.
 * `run_started` is handled by the caller (it creates the message).
 */
export function applyRunEvent(message: AssistantMessage, event: RunEvent): AssistantMessage {
  switch (event.type) {
    case "run_started":
    case "queue_changed":
    case "background_tasks_changed":
    case "title_changed":
      return message;
    case "steered":
      return {
        ...message,
        parts: [
          ...message.parts,
          {
            type: "steer",
            id: event.id,
            text: event.text,
            ...(event.images?.length ? { images: event.images } : {}),
          },
        ],
      };
    case "compaction": {
      const { type: _type, ...compaction } = event;
      const known = message.parts.some(
        (part) => part.type === "compaction" && part.id === event.id,
      );
      if (!known) {
        return { ...message, parts: [...message.parts, { type: "compaction", ...compaction }] };
      }
      return {
        ...message,
        parts: message.parts.map((part) =>
          part.type === "compaction" && part.id === event.id
            ? {
                ...part,
                status: event.status,
                tokensBefore: event.tokensBefore ?? part.tokensBefore,
                tokensAfter: event.tokensAfter ?? part.tokensAfter,
                summary: event.summary ?? part.summary,
                note: event.note ?? part.note,
              }
            : part,
        ),
      };
    }
    case "text_delta":
    case "reasoning_delta":
      // Thinking a provider keeps to itself arrives as empty deltas; they are not a part.
      if (!event.delta) {
        return message;
      }
      return {
        ...message,
        parts: appendText(
          message.parts,
          event.type === "text_delta" ? "text" : "reasoning",
          event.delta,
        ),
      };
    case "tool_started": {
      const existing = message.parts.find(
        (part): part is ToolPart => part.type === "tool" && part.callId === event.callId,
      );
      if (existing) {
        // A call shown while it was being written gets its name and title as they settle.
        if (!existing.writing) {
          return message;
        }
        return {
          ...message,
          parts: updateTool(message.parts, event.callId, (part) => ({
            ...part,
            name: event.name,
            title: event.title,
            writing: event.writing ? true : undefined,
          })),
        };
      }
      return {
        ...message,
        parts: [
          ...message.parts,
          {
            type: "tool",
            callId: event.callId,
            name: event.name,
            title: event.title,
            status: "running",
            ...(event.writing ? { writing: true } : {}),
          },
        ],
      };
    }
    case "tool_output":
      return {
        ...message,
        parts: updateTool(message.parts, event.callId, (part) => ({
          ...part,
          output: event.output,
        })),
      };
    case "approval_requested":
      return {
        ...message,
        parts: updateTool(message.parts, event.callId, (part) => ({
          ...part,
          status: "pending_approval",
          note: event.note,
          approvalId: event.approvalId,
          ...(event.canRemember ? { canRemember: true } : {}),
        })),
      };
    case "approval_resolved":
      return {
        ...message,
        parts: updateTool(message.parts, event.callId, (part) =>
          part.status === "pending_approval"
            ? {
                ...part,
                status: event.approved ? "running" : "denied",
                approvalId: undefined,
                canRemember: undefined,
              }
            : part,
        ),
      };
    case "questions_asked":
      return {
        ...message,
        parts: updateTool(message.parts, event.callId, (part) => ({
          ...part,
          questions: { id: event.questionsId, items: event.questions },
        })),
      };
    case "questions_closed":
      return {
        ...message,
        parts: updateTool(message.parts, event.callId, (part) =>
          part.questions?.id === event.questionsId ? { ...part, questions: undefined } : part,
        ),
      };
    case "tool_finished":
      return {
        ...message,
        parts: updateTool(message.parts, event.callId, (part) => ({
          ...part,
          questions: undefined,
          status: event.status,
          output: event.output,
          note: event.note ?? part.note,
        })),
      };
    case "checkpoint":
      return {
        ...message,
        checkpoint: {
          before: event.before ?? message.checkpoint?.before,
          after: event.after ?? message.checkpoint?.after,
          stateMark: event.stateMark ?? message.checkpoint?.stateMark,
        },
      };
    case "usage":
      return {
        ...message,
        usage: {
          inputTokens: event.inputTokens ?? message.usage?.inputTokens,
          outputTokens: event.outputTokens ?? message.usage?.outputTokens,
          costUsd: event.costUsd ?? message.usage?.costUsd,
          contextTokens: event.contextTokens ?? message.usage?.contextTokens,
          contextWindow: event.contextWindow ?? message.usage?.contextWindow,
          contextParts: event.contextParts ?? message.usage?.contextParts,
          contextPartsEstimated:
            event.contextParts === undefined
              ? message.usage?.contextPartsEstimated
              : event.contextPartsEstimated,
        },
      };
    case "run_finished":
      return {
        ...message,
        status: event.status,
        error: event.error,
        // A run that stops while a tool waits or runs leaves that tool unfinished.
        parts: message.parts.map((part) => {
          if (
            part.type === "tool" &&
            (part.status === "running" || part.status === "pending_approval")
          ) {
            return {
              ...part,
              status: event.status === "completed" ? "done" : "failed",
              approvalId: undefined,
              questions: undefined,
              writing: undefined,
            };
          }
          // The same goes for a compaction that was under way.
          if (part.type === "compaction" && part.status === "running") {
            return { ...part, status: event.status === "completed" ? "done" : "failed" };
          }
          return part;
        }),
      };
  }
}

/** First non-empty line of the first prompt, shortened, as a thread title. */
export function deriveThreadTitle(prompt: string): string {
  const line =
    prompt
      .split(/\r?\n/)
      .map((value) => value.trim())
      .find(Boolean) ?? "";
  if (!line) {
    return "New thread";
  }
  return line.length > 60 ? `${line.slice(0, 57)}…` : line;
}
