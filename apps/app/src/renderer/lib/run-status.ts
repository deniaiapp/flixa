import { toolAwaitsUser, type AssistantMessage } from "../../shared/types";
import { commonMessages } from "../messages/common";
import { messagesFor } from "./i18n";

/**
 * What a run is doing now, for the line under its reply: read from the last thing the
 * reply holds, since that is what the agent is on.
 */
export function runActivity(message: Pick<AssistantMessage, "parts">): string {
  const t = messagesFor(commonMessages);
  const last = message.parts.at(-1);
  if (!last) {
    return t("working");
  }
  switch (last.type) {
    case "reasoning":
      return t("thinking");
    case "text":
      return t("writing");
    case "compaction":
      return last.status === "running" ? t("compacting") : t("working");
    case "tool":
      // A call of a sub-agent's waits inside the call that started it.
      if (last.status === "pending_approval" || (!last.questions && toolAwaitsUser(last))) {
        return t("waitingForApproval");
      }
      // The model is still writing the call; then the tool itself runs.
      return last.status === "running" && !last.writing
        ? t("runningTool", { name: last.name })
        : t("working");
    default:
      return t("working");
  }
}
