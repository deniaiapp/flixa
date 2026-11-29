import {
  carriesConversation,
  isApiProvider,
  type ChatMessage,
  type ProviderId,
  type ProviderState,
} from "../shared/types";
import type { StoredThread } from "./store";

/** The most earlier conversation an agent gets as text after a rewind or a provider change. */
const MAX_CARRY_OVER_CHARS = 24_000;

/**
 * What was said in a message, in order. A reply is split where the user added a message to
 * its turn (a steer).
 */
function spokenTexts(message: ChatMessage): Array<{ role: "user" | "assistant"; text: string }> {
  if (message.role === "user") {
    return [{ role: "user", text: message.text.trim() }];
  }
  const texts: Array<{ role: "user" | "assistant"; text: string }> = [];
  for (const part of message.parts) {
    if ((part.type !== "text" && part.type !== "steer") || !part.text.trim()) {
      continue;
    }
    const role = part.type === "steer" ? "user" : "assistant";
    const last = texts.at(-1);
    if (last?.role === role) {
      last.text = `${last.text}\n\n${part.text.trim()}`;
    } else {
      texts.push({ role, text: part.text.trim() });
    }
  }
  return texts;
}

/** The text of a Responses item or an AI SDK message: a string, or its text parts joined. */
function itemText(item: unknown): string | null {
  if (!item || typeof item !== "object") {
    return null;
  }
  const content = (item as Record<string, unknown>)["content"];
  if (typeof content === "string") {
    return content;
  }
  if (!Array.isArray(content)) {
    return null;
  }
  return content
    .flatMap((part: unknown) => {
      const text = (part as Record<string, unknown> | null)?.["text"];
      return typeof text === "string" ? [text] : [];
    })
    .join("");
}

function isUserItem(item: unknown): boolean {
  const record = item as Record<string, unknown> | null;
  return record?.["role"] === "user" && record["type"] !== "function_call_output";
}

/** Alternating user and assistant texts, ending with the assistant, as most model APIs expect. */
function transcriptTurns(
  messages: readonly ChatMessage[],
): Array<{ role: string; content: string }> {
  const turns: Array<{ role: string; content: string }> = [];
  for (const { role, text } of messages.flatMap(spokenTexts)) {
    if (!text) {
      continue;
    }
    const last = turns.at(-1);
    if (last?.role === role) {
      last.content = `${last.content}\n\n${text}`;
    } else {
      turns.push({ role, content: text });
    }
  }
  if (turns.at(-1)?.role === "user") {
    turns.push({ role: "assistant", content: "(No reply.)" });
  }
  return turns;
}

/** Why an agent starts a new session with the conversation as text. */
const CARRY_OVER_REASONS = {
  rewind: "This conversation was rewound, so you are starting a new session.",
  switch:
    "This conversation was started with another assistant and continues with you, so you are starting a new session.",
  moved:
    "The project of this conversation now starts in another folder, so you are starting a new session there.",
} as const;

/**
 * The kept conversation as text, for an agent that starts a new session: after a rewind, or
 * when the thread changed to this agent from another provider.
 */
export function renderCarryOver(
  messages: readonly ChatMessage[],
  reason: keyof typeof CARRY_OVER_REASONS = "rewind",
): string | undefined {
  const turns = transcriptTurns(messages);
  if (turns.length === 0) {
    return undefined;
  }
  let body = turns
    .map((turn) => `${turn.role === "user" ? "User" : "Assistant"}:\n${turn.content}`)
    .join("\n\n");
  if (body.length > MAX_CARRY_OVER_CHARS) {
    body = `[Earlier messages omitted]\n${body.slice(-MAX_CARRY_OVER_CHARS)}`;
  }
  return [
    `${CARRY_OVER_REASONS[reason]} Its earlier messages follow; the tool calls made so far and their results are not included, and files may have changed since.`,
    "<earlier_conversation>",
    body,
    "</earlier_conversation>",
    "The user's new message:",
  ].join("\n");
}

/**
 * Cut a saved list of items back to where a turn began. `mark` is the list's length when the
 * turn started. It only holds while the list was not rewritten since (compaction replaces
 * earlier items), which shows as the item there no longer being that turn's user message.
 */
function cutAtMark(items: unknown[] | undefined, mark: number | undefined, text: string) {
  if (!items || mark === undefined || mark < 0 || mark >= items.length) {
    return null;
  }
  const item = items[mark];
  return isUserItem(item) && (itemText(item) ?? "").trim() === text.trim()
    ? items.slice(0, mark)
    : null;
}

/**
 * The saved state a provider starts from when it takes a thread over from another one. No
 * provider reads another's state (Responses items, AI SDK messages, an agent's session), so
 * only the text of the messages is carried: as the provider's own history where it keeps one,
 * as the head of the next message for an agent. Tool calls, their results, reasoning and
 * images are left behind.
 */
export function stateForNewProvider(
  provider: ProviderId,
  messages: readonly ChatMessage[],
  reason: "switch" | "moved" = "switch",
): ProviderState {
  if (messages.length === 0) {
    return {};
  }
  if (provider === "flixa") {
    return { flixaItems: transcriptTurns(messages) };
  }
  if (isApiProvider(provider)) {
    return { apiMessages: transcriptTurns(messages) };
  }
  return carriesConversation(provider) ? { carryOver: renderCarryOver(messages, reason) } : {};
}

/**
 * Take a saved thread along when its project's main folder changes. Agents keep their
 * sessions by working folder, so an agent's thread starts a new session there with the
 * conversation as text; Flixa's and the API-key providers' own history does not depend on
 * the folder and stays. Snapshots were taken of the old folder and are dropped: restoring
 * one into another folder would put the wrong files there.
 */
export function moveStoredThread(stored: StoredThread): void {
  const { thread } = stored;
  if (thread.provider !== "flixa" && !isApiProvider(thread.provider)) {
    stored.state = stateForNewProvider(thread.provider, thread.messages, "moved");
  }
  thread.messages = thread.messages.map((message) =>
    message.role === "assistant" && (message.checkpoint?.before || message.checkpoint?.after)
      ? { ...message, checkpoint: { stateMark: message.checkpoint.stateMark } }
      : message,
  );
}

export interface RewindResult {
  /** The removed user message's text, to edit and send again. */
  text: string;
  /** Snapshot of the project folder before that turn, when one was taken. */
  before: string | undefined;
  removed: ChatMessage[];
}

/**
 * Remove a user message and everything after it from a saved thread, and take the
 * provider's conversation state back with it:
 *
 * - Flixa and the API-key providers keep their own item list, which is cut at the turn. If
 *   it was compacted since, it is rebuilt from the kept messages' text.
 * - Agents (Codex, Claude Code, ACP) keep the conversation themselves and cannot go back, so
 *   their session is dropped and the next message carries the kept conversation as text.
 *   Antigravity's session is dropped too, but it gets no text (`carriesConversation`): its
 *   next message begins a session that knows nothing of the thread.
 */
export function rewindStoredThread(stored: StoredThread, messageId: string): RewindResult {
  const { thread } = stored;
  const index = thread.messages.findIndex(
    (message) => message.role === "user" && message.id === messageId,
  );
  const target = thread.messages[index];
  if (index === -1 || target?.role !== "user") {
    throw new Error("That message is no longer in the thread.");
  }
  const reply = thread.messages[index + 1];
  const checkpoint = reply?.role === "assistant" ? reply.checkpoint : undefined;
  const kept = thread.messages.slice(0, index);
  const removed = thread.messages.slice(index);

  let state: ProviderState = {};
  if (kept.length > 0) {
    if (thread.provider === "flixa") {
      state = {
        flixaItems:
          cutAtMark(stored.state.flixaItems, checkpoint?.stateMark, target.text) ??
          transcriptTurns(kept),
      };
    } else if (isApiProvider(thread.provider)) {
      state = {
        apiMessages:
          cutAtMark(stored.state.apiMessages, checkpoint?.stateMark, target.text) ??
          transcriptTurns(kept),
      };
    } else if (carriesConversation(thread.provider)) {
      state = { carryOver: renderCarryOver(kept) };
    }
  }

  stored.state = state;
  thread.messages = kept;
  thread.updatedAt = Date.now();
  if (kept.length === 0) {
    thread.title = "New thread";
  }
  return { text: target.text, before: checkpoint?.before, removed };
}
