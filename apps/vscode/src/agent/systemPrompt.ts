import { buildProjectContext, type ProjectContextOptions } from '@deniai/flixa-core/node';
import { AGENT_SYSTEM_PROMPT } from '../llm/prompts';

/** The text of the last message the user sent, from a Responses input. */
export function latestUserText(input: readonly unknown[]): string | undefined {
  for (let index = input.length - 1; index >= 0; index -= 1) {
    const item = input[index] as { role?: unknown; type?: unknown; content?: unknown } | null;
    if (item?.role === 'user' && item.type !== 'function_call_output') {
      return typeof item.content === 'string' ? item.content : undefined;
    }
  }
  return undefined;
}

/**
 * The agent's system prompt with the project's context after it, as every Flixa client
 * gives it: the instruction files of the folder hierarchy (AGENTS.md, CLAUDE.md), a git
 * snapshot, and commit guidance for a message that asks for a commit.
 */
export async function buildAgentSystemPrompt(
  workspaceRoot: string,
  input: readonly unknown[],
  options?: ProjectContextOptions,
): Promise<string> {
  const context = await buildProjectContext(workspaceRoot, {
    ...options,
    latestUserPrompt: latestUserText(input),
  });
  return context ? `${AGENT_SYSTEM_PROMPT}\n\n${context}` : AGENT_SYSTEM_PROMPT;
}

/** A Responses input with the text of the user's last message replaced. */
export function withLatestUserText(input: readonly unknown[], text: string): unknown[] {
  const items = [...input];
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index] as { role?: unknown; type?: unknown; content?: unknown } | null;
    if (item?.role === 'user' && item.type !== 'function_call_output') {
      if (typeof item.content === 'string') {
        items[index] = { ...item, content: text };
      }
      break;
    }
  }
  return items;
}
