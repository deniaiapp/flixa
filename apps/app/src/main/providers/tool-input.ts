/** Tools whose input is a command line, under the names the agents give them. */
const SHELL_TOOLS: ReadonlySet<string> = new Set(["Bash", "PowerShell"]);

/** Tools that hand a task to a sub-agent. */
const SUBAGENT_TOOLS: ReadonlySet<string> = new Set(["Task", "Agent"]);

/**
 * What a tool call was given, in full, for `ToolPart.input`: the whole command of a shell
 * call (its title has the first line, shortened), the task of a sub-agent. Other tools
 * say what they work on in their title.
 */
export function toolInputText(name: string, input: Record<string, unknown>): string | undefined {
  const key = SHELL_TOOLS.has(name) ? "command" : SUBAGENT_TOOLS.has(name) ? "prompt" : null;
  const value = key ? input[key] : undefined;
  return typeof value === "string" && value.trim() ? value : undefined;
}
