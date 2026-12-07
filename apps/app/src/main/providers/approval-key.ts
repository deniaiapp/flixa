/**
 * What "Always allow in this thread" remembers about a tool call the user approved: the
 * key of the calls that then run without asking, for as long as the app is open.
 *
 * - A shell command: that exact command. Another command asks again.
 * - Any other tool: the tool (every edit, every call of one MCP tool, every web search).
 *
 * Null when a call cannot be remembered (a command too long to compare by eye).
 */
export function approvalKey(tool: string, input: Readonly<Record<string, unknown>>): string | null {
  if (SHELL_TOOLS.has(tool)) {
    const command = typeof input["command"] === "string" ? input["command"].trim() : "";
    if (!command || command.length > MAX_COMMAND_LENGTH) {
      return null;
    }
    // A command asked to run outside of the sandbox is not the same request.
    return `${input["run_outside_sandbox"] === true ? "unsandboxed" : "shell"}:${command}`;
  }
  return tool ? `tool:${tool}` : null;
}

/** The key of a shell command an agent names by itself (Codex). */
export function shellApprovalKey(command: string): string | null {
  return approvalKey("Bash", { command });
}

const SHELL_TOOLS: ReadonlySet<string> = new Set(["Bash", "bash", "shell", "execute"]);
const MAX_COMMAND_LENGTH = 2000;
