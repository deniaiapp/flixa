import { projectContextBlocks } from "@deniai/flixa-core/node";
import { loadSkills, formatSkillsForPrompt } from "@deniai/flixa-core/node";
import { formatSubagentListForPrompt, loadSubagents } from "@deniai/flixa-core/node";

/**
 * What a chat session's system prompt holds after the agent's own: the project's context
 * from `@deniai/flixa-core` (instruction files, git snapshot, commit guidance), the CLI's
 * skills and sub-agents, and the user's `--system` text.
 */
export async function buildInstructionSystemPrompt(
  cwdValue: string,
  customSystemPrompt?: string,
  latestUserPrompt?: string,
): Promise<string | undefined> {
  const context = await projectContextBlocks(cwdValue, { latestUserPrompt });
  const customSubagents = loadSubagents(cwdValue).filter((agent) => agent.source !== "builtin");
  const parts = [
    context.instructions,
    context.git,
    formatSkillsForPrompt(loadSkills(cwdValue)),
    customSubagents.length > 0 ? formatSubagentListForPrompt(loadSubagents(cwdValue)) : undefined,
    context.commit,
    customSystemPrompt?.trim(),
  ].filter((part): part is string => Boolean(part));
  return parts.length > 0 ? parts.join("\n\n") : undefined;
}
