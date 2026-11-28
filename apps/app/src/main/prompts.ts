import { readFile } from "node:fs/promises";
import { join } from "node:path";

const MAX_INSTRUCTIONS_CHARS = 20_000;
const INSTRUCTION_FILES = ["AGENTS.md", "CLAUDE.md"];

const BASE_PROMPT = `You are Flixa, a coding agent running in Deni AI Flixa App. Complete the user's request in their workspace by using the available tools.

Keep working until the request is completely resolved. Read and search the workspace before modifying it (Read, Grep, Glob, LS). Use Edit for precise changes, Write for new or fully replaced files, Delete only when requested, and Bash for development commands. Every tool call needs a short "reason" argument. After each tool result, continue with the next required step. Do not stop after describing a possible change when the change itself is requested.

Tool paths are relative to the workspace unless an absolute path is required. Keep all file changes inside the workspace. Do not run destructive system commands, access unrelated credentials, or use interactive commands.

When no more tools are needed, reply with a concise summary of the completed work and the verification performed. Format replies in Markdown.`;

/** Project instructions from AGENTS.md (or CLAUDE.md) at the workspace root, if present. */
async function readProjectInstructions(workspaceRoot: string): Promise<string | null> {
  for (const name of INSTRUCTION_FILES) {
    try {
      const text = (await readFile(join(workspaceRoot, name), "utf8")).trim();
      if (text) {
        const clipped =
          text.length > MAX_INSTRUCTIONS_CHARS
            ? `${text.slice(0, MAX_INSTRUCTIONS_CHARS)}\n…(truncated)`
            : text;
        return `Project instructions from ${name}:\n\n${clipped}`;
      }
    } catch {
      // Try the next file.
    }
  }
  return null;
}

/** System prompt for the providers that run Flixa's own tools (Flixa, Anthropic API). */
export async function buildAgentInstructions(
  workspaceRoot: string,
  extraPaths: readonly string[] = [],
): Promise<string> {
  const environment = [
    `Workspace root: ${workspaceRoot}`,
    ...(extraPaths.length > 0
      ? [
          `Additional folders of this project (also part of the workspace; use absolute paths for them): ${extraPaths.join(", ")}`,
        ]
      : []),
    `Platform: ${process.platform} (${process.arch})`,
    `Shell: ${process.platform === "win32" ? "PowerShell" : (process.env["SHELL"] ?? "/bin/sh")}`,
    `Today: ${new Date().toISOString().slice(0, 10)}`,
  ].join("\n");
  const project = await readProjectInstructions(workspaceRoot);
  return [BASE_PROMPT, `Environment:\n${environment}`, project].filter(Boolean).join("\n\n");
}
