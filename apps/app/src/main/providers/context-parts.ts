import { estimateTokens } from "@deniai/flixa-core";
import type { ContextPart } from "../../shared/types";

/**
 * What a conversation's context is made of, for the context meter. The API-based providers
 * (Flixa, API keys) are not told this by their model, so each kind of content is estimated
 * from its text; Claude Code and Codex report their own numbers.
 */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The order the parts are listed in; a part with nothing in it is left out. */
const ORDER = [
  "System prompt",
  "Tool definitions",
  "Summary of earlier conversation",
  "Your messages",
  "Images",
  "Replies",
  "Reasoning",
  "Tool calls",
  "Tool results",
] as const;

type PartLabel = (typeof ORDER)[number];

class Tally {
  private readonly tokens = new Map<PartLabel, number>();

  add(label: PartLabel, content: unknown): void {
    const tokens = estimateTokens(content);
    if (tokens > 0) {
      this.tokens.set(label, (this.tokens.get(label) ?? 0) + tokens);
    }
  }

  parts(): ContextPart[] {
    return ORDER.flatMap((label) => {
      const tokens = this.tokens.get(label);
      return tokens ? [{ label, tokens }] : [];
    });
  }
}

/** How core's compaction begins the message that carries the summary (`compact.ts`). */
const SUMMARY_PREFACE = "This session continues from an earlier conversation that was compacted";

/** A user message: its text is the user's (or a compaction's summary), its images count apart. */
function addUserContent(tally: Tally, content: unknown, imageTypes: readonly string[]): void {
  const blocks = Array.isArray(content) ? content : [content];
  for (const block of blocks) {
    if (isRecord(block) && imageTypes.includes(String(block["type"]))) {
      // What `estimateTokens` counts an inline image as, whatever its data.
      tally.add("Images", "data:image/png;base64,");
      continue;
    }
    const text = isRecord(block) ? block["text"] : block;
    const summary = typeof text === "string" && text.startsWith(SUMMARY_PREFACE);
    tally.add(summary ? "Summary of earlier conversation" : "Your messages", text);
  }
}

/**
 * Flixa's conversation (Responses items), with the instructions and tool definitions that go
 * with every request.
 */
export function responsesContextParts(input: {
  items: readonly unknown[];
  instructions: string;
  tools: readonly unknown[];
}): ContextPart[] {
  const tally = new Tally();
  tally.add("System prompt", input.instructions);
  tally.add("Tool definitions", input.tools);
  for (const item of input.items) {
    if (!isRecord(item)) {
      continue;
    }
    switch (item["type"]) {
      case "function_call":
        tally.add("Tool calls", [item["name"], item["arguments"]]);
        continue;
      case "function_call_output":
        tally.add("Tool results", item["output"]);
        continue;
      case "reasoning":
        tally.add("Reasoning", item);
        continue;
      default:
        break;
    }
    if (item["role"] === "user") {
      addUserContent(tally, item["content"], ["input_image"]);
    } else if (item["role"] === "assistant") {
      tally.add("Replies", item["content"]);
    } else if (item["role"] === "system" || item["role"] === "developer") {
      tally.add("System prompt", item["content"]);
    }
  }
  return tally.parts();
}

/** An API-key provider's conversation (AI SDK model messages), with its system prompt and tools. */
export function modelMessagesContextParts(input: {
  messages: readonly unknown[];
  system: string;
  tools: readonly unknown[];
}): ContextPart[] {
  const tally = new Tally();
  tally.add("System prompt", input.system);
  tally.add("Tool definitions", input.tools);
  for (const message of input.messages) {
    if (!isRecord(message)) {
      continue;
    }
    const { role, content } = message;
    if (role === "user") {
      addUserContent(tally, content, ["image", "file"]);
    } else if (role === "system") {
      tally.add("System prompt", content);
    } else if (role === "tool") {
      tally.add("Tool results", content);
    } else if (role === "assistant") {
      for (const block of Array.isArray(content) ? content : [content]) {
        const type = isRecord(block) ? block["type"] : "text";
        tally.add(
          type === "tool-call" ? "Tool calls" : type === "reasoning" ? "Reasoning" : "Replies",
          isRecord(block) && type === "text" ? block["text"] : block,
        );
      }
    }
  }
  return tally.parts();
}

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
