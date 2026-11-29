import { modelMessagesContextParts, responsesContextParts } from "@deniai/flixa-core";
import type { ContextPart } from "../../shared/types";

/**
 * What a conversation's context is made of, for the context meter. The API-based providers
 * (Flixa, API keys) are not told this by their model, so each kind of content is estimated
 * from its text; Claude Code and Codex report their own numbers.
 */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// The estimates for Flixa's own agent are every client's: see `@deniai/flixa-core`.
export { modelMessagesContextParts, responsesContextParts };

/** Claude Code's own names for the rows this app shows under a clearer one. */
const CLAUDE_LABELS: Readonly<Record<string, string>> = {
  system_prompt: "System prompt",
  system_tools: "Tool definitions",
  mcp_tools: "MCP tools",
  mcp_instructions: "MCP instructions",
  custom_agents: "Custom agents",
  memory_files: "Memory files",
  skills: "Skills",
  messages: "Messages",
  autocompact_buffer: "Kept free for summarizing",
  compact_buffer: "Kept free for summarizing",
};

/**
 * Claude Code's breakdown of its context (`getContextUsage`): what takes room, and what it
 * keeps free for its own compaction. Free space and tool schemas kept out of the window
 * are not parts of it.
 */
export function claudeContextParts(usage: unknown): ContextPart[] {
  const categories =
    isRecord(usage) && Array.isArray(usage["categories"]) ? usage["categories"] : [];
  return categories.flatMap((category): ContextPart[] => {
    if (!isRecord(category) || typeof category["tokens"] !== "number" || category["tokens"] <= 0) {
      return [];
    }
    const kind = category["kind"];
    if (kind !== "used" && kind !== "buffer") {
      return [];
    }
    const id = typeof category["id"] === "string" ? category["id"] : "";
    const label = CLAUDE_LABELS[id] ?? String(category["name"] ?? "Other");
    return [
      { label, tokens: category["tokens"], ...(kind === "buffer" ? { reserved: true } : {}) },
    ];
  });
}

/**
 * Codex's last request by kind of token (`ThreadTokenUsage.last`): what it read again from
 * the cache, what was new, and what it wrote. Codex does not say what the input is made of.
 */
export function codexContextParts(last: unknown): ContextPart[] {
  if (!isRecord(last)) {
    return [];
  }
  const count = (name: string) => {
    const value = last[name];
    return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
  };
  const cached = Math.min(count("cachedInputTokens"), count("inputTokens"));
  const reasoning = Math.min(count("reasoningOutputTokens"), count("outputTokens"));
  return [
    { label: "Earlier conversation (cached)", tokens: cached },
    { label: "New since the last request", tokens: count("inputTokens") - cached },
    { label: "Reasoning", tokens: reasoning },
    { label: "Reply and tool calls", tokens: count("outputTokens") - reasoning },
  ].filter((part) => part.tokens > 0);
}
