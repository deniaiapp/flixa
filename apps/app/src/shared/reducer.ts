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

/** A tool call of the reply, or of a sub-agent's conversation inside one. */
function findTool(parts: AssistantPart[], callId: string): ToolPart | undefined {
  for (const part of parts) {
    if (part.type !== "tool") {
      continue;
    }
    if (part.callId === callId) {
      return part;
    }
    const inner = part.transcript ? findTool(part.transcript, callId) : undefined;
    if (inner) {
      return inner;
    }
  }
  return undefined;
}

/** Change a tool call wherever it is. The same array comes back when it is nowhere. */
function updateTool(
  parts: AssistantPart[],
  callId: string,
  update: (part: ToolPart) => ToolPart,
): AssistantPart[] {
  let changed = false;
  const next = parts.map((part) => {
    if (part.type !== "tool") {
      return part;
    }
    if (part.callId === callId) {
      changed = true;
      return update(part);
    }
    if (!part.transcript) {
      return part;
    }
    const transcript = updateTool(part.transcript, callId, update);
    if (transcript === part.transcript) {
      return part;
    }
    changed = true;
    return { ...part, transcript };
  });
  return changed ? next : parts;
}

function removeTool(parts: AssistantPart[], callId: string): AssistantPart[] {
  return parts
    .filter((part) => part.type !== "tool" || part.callId !== callId)
    .map((part) =>
      part.type === "tool" && part.transcript
        ? { ...part, transcript: removeTool(part.transcript, callId) }
        : part,
    );
}

type ToolStarted = Extract<RunEvent, { type: "tool_started" }>;

function startTool(parts: AssistantPart[], event: ToolStarted): AssistantPart[] {
  const existing = findTool(parts, event.callId);
  const parent =
    event.parentCallId && event.parentCallId !== event.callId
      ? findTool(parts, event.parentCallId)
      : undefined;
  if (!existing) {
    // A sub-agent that is not in this reply (one left in the background by an earlier
    // turn): its calls are not the reply's own.
    if (event.parentCallId && !parent) {
      return parts;
    }
    const started: ToolPart = {
      type: "tool",
      callId: event.callId,
      name: event.name,
      title: event.title,
      status: "running",
      ...(event.writing ? { writing: true } : {}),
      ...(event.input === undefined ? {} : { input: event.input }),
    };
    return parent
      ? updateTool(parts, parent.callId, (part) => ({
          ...part,
          transcript: [...(part.transcript ?? []), started],
        }))
      : [...parts, started];
  }
  // A call shown while it was being written gets its name and title as they settle.
  let next = updateTool(parts, event.callId, (part) => ({
    ...part,
    ...(part.writing
      ? { name: event.name, title: event.title, writing: event.writing ? true : undefined }
      : {}),
    ...(event.input === undefined ? {} : { input: event.input }),
  }));
  // Shown before its sub-agent was known (an approval asked early): it moves to it.
  const inPlace = parent?.transcript?.some(
    (part) => part.type === "tool" && part.callId === event.callId,
  );
  if (parent && !inPlace && !findTool([existing], parent.callId)) {
    const moved = findTool(next, event.callId);
    if (moved) {
      next = updateTool(removeTool(next, event.callId), parent.callId, (part) => ({
        ...part,
        transcript: [...(part.transcript ?? []), moved],
      }));
    }
  }
  return next;
}

/** A run that stops while a tool waits or runs leaves that tool unfinished. */
function settleTools(parts: AssistantPart[], completed: boolean): AssistantPart[] {
  return parts.map((part) => {
    if (part.type === "tool") {
      const transcript = part.transcript ? settleTools(part.transcript, completed) : undefined;
      if (part.status === "running" || part.status === "pending_approval") {
        return {
          ...part,
          status: completed ? "done" : "failed",
          approvalId: undefined,
          questions: undefined,
          writing: undefined,
          ...(transcript ? { transcript } : {}),
        };
      }
      return transcript ? { ...part, transcript } : part;
    }
    // The same goes for a compaction that was under way.
    if (part.type === "compaction" && part.status === "running") {
      return { ...part, status: completed ? "done" : "failed" };
    }
    return part;
  });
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
      {
        const kind = event.type === "text_delta" ? "text" : "reasoning";
        const { parentCallId, delta } = event;
        return {
          ...message,
          // A sub-agent's words stay in its call; without the call they are not the reply's.
          parts: parentCallId
            ? updateTool(message.parts, parentCallId, (part) => ({
                ...part,
                transcript: appendText(part.transcript ?? [], kind, delta),
              }))
            : appendText(message.parts, kind, delta),
        };
      }
    case "tool_started":
      return { ...message, parts: startTool(message.parts, event) };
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
        parts: settleTools(message.parts, event.status === "completed"),
      };
  }
}

/** How much of a reply a notification shows. */
const SUMMARY_LIMIT = 200;

/**
 * The start of what a reply ended with (its last text, after the last tool call), as
 * plain text on one line: what a notification says of a finished run. Empty when the
 * reply ended without text.
 */
export function replySummary(message: AssistantMessage): string {
  const last = message.parts.findLast((part) => part.type === "text" && part.text.trim() !== "");
  if (!last || last.type !== "text") {
    return "";
  }
  const text = last.text
    // Code blocks and tables say little in a line of text.
    .replace(/^\s*(```|~~~)[\s\S]*?^\s*\1.*$/gm, " ")
    .replace(/^\s*\|.*\|\s*$/gm, " ")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s*(?:#{1,6}|>|[-*+]|\d+[.)])\s+/gm, "")
    .replace(/(\*\*|__|~~|`)/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return text.length > SUMMARY_LIMIT ? `${text.slice(0, SUMMARY_LIMIT - 1)}…` : text;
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
