import type { AssistantMessage } from "../../shared/types";

/**
 * What a run is doing now, for the line under its reply: read from the last thing the
 * reply holds, since that is what the agent is on.
 */
export function runActivity(message: Pick<AssistantMessage, "parts">): string {
  const last = message.parts.at(-1);
  if (!last) {
    return "Working…";
  }
  switch (last.type) {
    case "reasoning":
      return "Thinking…";
    case "text":
      return "Writing…";
    case "compaction":
      return last.status === "running" ? "Compacting the conversation…" : "Working…";
    case "tool":
      if (last.status === "pending_approval") {
        return "Waiting for your approval…";
      }
      // The model is still writing the call; then the tool itself runs.
      return last.status === "running" && !last.writing ? `Running ${last.name}…` : "Working…";
    default:
      return "Working…";
  }
}
