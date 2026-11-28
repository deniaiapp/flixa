import { applyRunEvent, deriveThreadTitle } from "../../shared/reducer";
import type { RunEvent, Thread } from "../../shared/types";

/** Apply a streamed run event to the open thread (same reducer as the main process). */
export function applyThreadEvent(thread: Thread, event: RunEvent): Thread {
  if (event.type === "run_started") {
    if (thread.messages.some((message) => message.id === event.message.id)) {
      return thread;
    }
    const isFirst = thread.messages.length === 0;
    return {
      ...thread,
      title: isFirst ? deriveThreadTitle(event.userMessage.text || "Image") : thread.title,
      messages: [...thread.messages, event.userMessage, event.message],
    };
  }
  if (event.type === "title_changed") {
    return { ...thread, title: event.title };
  }
  if (event.type === "queue_changed") {
    return { ...thread, queued: event.queued };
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
