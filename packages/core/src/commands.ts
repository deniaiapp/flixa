/**
 * Slash commands of the Flixa agent, the same in every client: a few built in, and the
 * user's own prompt templates (`node/commands.ts` reads those from disk). A client lists
 * them, and asks `resolveAgentCommand` what a message does before it sends it.
 */

/** A command as a client lists it. */
export interface AgentCommandInfo {
  /** Without the slash. */
  name: string;
  description: string;
  /** The arguments it takes, as its author wrote them: `<file>`. */
  argumentHint?: string;
}

/** A prompt template of the user's: a Markdown file whose name is the command's. */
export interface CustomCommand extends AgentCommandInfo {
  /** The template: the file without its front matter. */
  body: string;
  /** The file it was read from. */
  source: string;
  /** From the home folder, or from the project (or a folder above it). */
  scope: "user" | "project";
}

/** What a message that is a command does instead of going to the model as it is. */
export type AgentCommandRun =
  /** The message the model gets in its place. */
  | { kind: "prompt"; prompt: string }
  /** Summarize the conversation now. */
  | { kind: "compact"; instructions: string }
  /** Say what the conversation's context holds; nothing is sent. */
  | { kind: "context" }
  /** Show or add memory notes (`runMemoryCommand` with what follows the name). */
  | { kind: "memory"; args: string }
  /** List the MCP servers, approve or reconnect one (`runMcpCommand`). */
  | { kind: "mcp"; args: string };

export const INIT_PROMPT = `Set up a minimal AGENTS.md for this repo. AGENTS.md is loaded into coding-agent sessions, so it must be concise — only include what an agent would get wrong without it.

Please analyze the codebase and either create or improve AGENTS.md.

Goals:
- If AGENTS.md does not exist, write one at the project root.
- If AGENTS.md already exists, review it and propose or apply focused improvements instead of replacing good repo-specific guidance.
- Keep it concise and specific to this repository.

What to include when applicable:
1. Commands agents will commonly need: build, lint, test, dev, and any single-test or targeted verification commands that are non-obvious.
2. High-level architecture and structure that requires reading multiple files to understand.
3. Important workflow notes, setup quirks, environment details, conventions, and gotchas that would help an agent avoid mistakes.
4. Important project-specific guidance from existing instruction files such as README.md, CLAUDE.md, AGENTS.md, .cursor/rules, .cursorrules, .github/copilot-instructions.md, .windsurfrules, .clinerules, or .mcp.json.

What to avoid:
- Generic software advice.
- Obvious file listings or conventions the agent can infer from the codebase.
- Made-up sections or filler.
- Repeating the same guidance in multiple sections.

Prefix the file with exactly:
# AGENTS.md

This file provides guidance to coding agents when working with this repository.
`;

export const REVIEW_PROMPT = `Review the uncommitted changes in this workspace. Do not change any file.

Look at them first: git status, then git diff for staged and unstaged changes, and the content of untracked files. Read the surrounding code where a change cannot be judged alone.

Report what a careful reviewer would send back: bugs and wrong behavior first, then missing error handling, risky edge cases, and tests that are missing for what changed. For each finding give the file and line, what goes wrong, and in which situation. Leave out style remarks and praise. If nothing is wrong, say so in one sentence.`;

interface BuiltInCommand extends AgentCommandInfo {
  /** The message the model gets; a command without one is run by the client. */
  prompt?: string;
  /** Needs a client that can summarize its conversation. */
  compacts?: boolean;
}

const BUILT_IN_COMMANDS: readonly BuiltInCommand[] = [
  {
    name: "compact",
    description: "Summarize the conversation to free up context",
    argumentHint: "[what to keep]",
    compacts: true,
  },
  { name: "context", description: "Show what the conversation's context holds" },
  {
    name: "memory",
    description: "Show or add memory notes",
    argumentHint: "[project|user <note>]",
  },
  {
    name: "mcp",
    description: "Show the MCP servers and their tools",
    argumentHint: "[approve|reconnect|login|logout <server>]",
  },
  {
    name: "init",
    description: "Create or improve AGENTS.md for this project",
    prompt: INIT_PROMPT,
  },
  {
    name: "review",
    description: "Review the uncommitted changes",
    argumentHint: "[what to look at]",
    prompt: REVIEW_PROMPT,
  },
];

/** What a client can do, which decides the commands it has. */
export interface AgentCommandOptions {
  /** The client can summarize its conversation: there is a `/compact`. */
  compacts: boolean;
}

function builtIns(options: AgentCommandOptions): BuiltInCommand[] {
  return BUILT_IN_COMMANDS.filter((command) => options.compacts || !command.compacts);
}

/** The names of the built-in commands. */
export function builtInCommandNames(options: AgentCommandOptions = { compacts: true }): string[] {
  return builtIns(options).map((command) => command.name);
}

/**
 * A message that begins with a command: its name in lower case, and what follows it. Null
 * for any other message, and for a lone slash.
 */
export function parseCommandInvocation(message: string): { name: string; args: string } | null {
  const match = /^\/(\S+)(?:\s+([\s\S]*))?$/.exec(message.trim());
  if (!match) {
    return null;
  }
  return { name: (match[1] ?? "").toLowerCase(), args: (match[2] ?? "").trim() };
}

/** The `key: value` lines between `---` at the top of a command file, and the rest. */
export function parseFrontMatter(raw: string): { meta: Record<string, string>; body: string } {
  const text = raw.replace(/^﻿/, "");
  const match = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  if (!match) {
    return { meta: {}, body: text.trim() };
  }
  const meta: Record<string, string> = {};
  for (const line of (match[1] ?? "").split(/\r?\n/)) {
    const colon = line.indexOf(":");
    if (colon > 0) {
      meta[line.slice(0, colon).trim().toLowerCase()] = line
        .slice(colon + 1)
        .trim()
        .replace(/^(["'])(.*)\1$/, "$2");
    }
  }
  return { meta, body: text.slice(match[0].length).trim() };
}

/**
 * A prompt template with its arguments: `$ARGUMENTS` is all of them, `$1` to `$9` each one
 * (quotes keep words together). In one pass, so `$1` inside an argument stays as typed.
 * A template that names none gets them at its end, as Claude Code does.
 */
export function expandCommandTemplate(body: string, args: string): string {
  const words = [...args.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map(
    (match) => match[1] ?? match[2] ?? match[3] ?? "",
  );
  let used = false;
  const expanded = body.replace(/\$ARGUMENTS|\$([1-9])/g, (_match, digit?: string) => {
    used = true;
    return digit ? (words[Number(digit) - 1] ?? "") : args;
  });
  return used || !args ? expanded : `${expanded.trimEnd()}\n\nARGUMENTS: ${args}`;
}

/** The prompt template a message calls, with what follows its name. */
export function findCustomCommand(
  commands: readonly CustomCommand[],
  message: string,
): { command: CustomCommand; args: string } | null {
  const invocation = parseCommandInvocation(message);
  const command = invocation
    ? commands.find((candidate) => candidate.name.toLowerCase() === invocation.name)
    : undefined;
  return command && invocation ? { command, args: invocation.args } : null;
}

function info({ name, description, argumentHint }: AgentCommandInfo): AgentCommandInfo {
  return { name, description, ...(argumentHint ? { argumentHint } : {}) };
}

/**
 * The commands a client offers: the built-in ones, then the user's (`loadCustomCommands`).
 * A prompt template of the user's takes the place of a built-in prompt of its name (their
 * own `/review` is the one they get); `/compact`, `/context`, `/memory` and `/mcp` are never
 * a file's.
 */
export function listAgentCommands(
  custom: readonly CustomCommand[],
  options: AgentCommandOptions,
): AgentCommandInfo[] {
  const own = builtIns(options);
  const fixed = new Set(own.filter((command) => !command.prompt).map((command) => command.name));
  const users = custom.filter((command) => !fixed.has(command.name.toLowerCase()));
  const replaced = new Set(users.map((command) => command.name.toLowerCase()));
  return [...own.filter((command) => !replaced.has(command.name)), ...users].map(info);
}

/**
 * What a message does when it is a command; null for any other message, which goes to the
 * model as typed (a path such as `/usr/bin` is no command). The user's own template wins
 * over a built-in prompt of its name, but never over `/compact` or `/context`.
 */
export function resolveAgentCommand(
  message: string,
  custom: readonly CustomCommand[],
  options: AgentCommandOptions,
): AgentCommandRun | null {
  const invocation = parseCommandInvocation(message);
  if (!invocation) {
    return null;
  }
  const builtIn = builtIns(options).find((command) => command.name === invocation.name);
  if (builtIn && !builtIn.prompt) {
    if (builtIn.name === "compact") {
      return { kind: "compact", instructions: invocation.args };
    }
    if (builtIn.name === "memory" || builtIn.name === "mcp") {
      return { kind: builtIn.name, args: invocation.args };
    }
    return { kind: "context" };
  }
  const template =
    custom.find((command) => command.name.toLowerCase() === invocation.name)?.body ??
    builtIn?.prompt;
  return template === undefined
    ? null
    : { kind: "prompt", prompt: expandCommandTemplate(template, invocation.args) };
}

function formatTokens(tokens: number): string {
  return tokens >= 1000 ? `${(tokens / 1000).toFixed(tokens >= 10_000 ? 0 : 1)}k` : String(tokens);
}

/** The reply to `/context`: the parts of a conversation's context, as a Markdown table. */
export function contextReport(
  parts: ReadonlyArray<{ label: string; tokens: number }>,
  window?: number,
): string {
  const total = parts.reduce((sum, part) => sum + part.tokens, 0);
  const share = (tokens: number) => (total > 0 ? `${Math.round((tokens / total) * 100)}%` : "0%");
  const of =
    window && window > 0
      ? ` of ${formatTokens(window)} (${Math.round((total / window) * 100)}%)`
      : "";
  return [
    `**Context:** about ${formatTokens(total)} tokens${of}. The numbers are estimates.`,
    "",
    "| Part | Tokens | Share |",
    "| --- | ---: | ---: |",
    ...[...parts]
      .sort((left, right) => right.tokens - left.tokens)
      .map((part) => `| ${part.label} | ${formatTokens(part.tokens)} | ${share(part.tokens)} |`),
  ].join("\n");
}
