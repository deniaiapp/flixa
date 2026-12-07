import { applyRunEvent, deriveThreadTitle } from "../../shared/reducer";
import type { RunEvent, Thread } from "../../shared/types";
import { threadMessages } from "../messages/thread";
import { messagesFor } from "./i18n";

/** Apply a streamed run event to the open thread (same reducer as the main process). */
export function applyThreadEvent(thread: Thread, event: RunEvent): Thread {
  if (event.type === "run_started") {
    if (thread.messages.some((message) => message.id === event.message.id)) {
      return thread;
    }
    const isFirst = thread.messages.length === 0;
    return {
      ...thread,
      title:
        isFirst && event.userMessage
          ? deriveThreadTitle(event.userMessage.text || messagesFor(threadMessages)("imageTitle"))
          : thread.title,
      // The agent begins a turn itself, without a message, when a background task of its ends.
      messages: [
        ...thread.messages,
        ...(event.userMessage ? [event.userMessage] : []),
        event.message,
      ],
    };
  }
  if (event.type === "title_changed") {
    return { ...thread, title: event.title };
  }
  if (event.type === "queue_changed") {
    return { ...thread, queued: event.queued };
  }
  if (event.type === "background_tasks_changed") {
    return { ...thread, backgroundTasks: event.tasks };
  }
  let index = -1;
  for (let i = thread.messages.length - 1; i >= 0; i -= 1) {
    const message = thread.messages[i];
    if (message?.role === "assistant" && message.status === "running") {
      index = i;
      break;
    }
  }
  if (index === -1) {
    return thread;
  }
  const messages = [...thread.messages];
  const target = messages[index];
  if (target?.role === "assistant") {
    messages[index] = applyRunEvent(target, event);
  }
  return { ...thread, messages };
}

export function isThreadRunning(thread: Thread | null): boolean {
  const last = thread?.messages.at(-1);
  return last?.role === "assistant" && last.status === "running";
}
