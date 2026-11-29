/**
 * Slash commands of the message box: `/name` typed as the first word of a message. One
 * with `run` is the app's own and acts at once; one without is the agent's, and goes to it
 * as the message.
 */
export interface SlashCommand {
  /** Without the slash. */
  name: string;
  description: string;
  /** What follows the name: the arguments an agent's command takes. */
  argumentHint?: string;
  /** The app's shortcut for the same thing, when it has one. */
  shortcut?: string;
  run?: () => void;
}

const MAX_QUERY = 60;

/**
 * The command being typed, if any: the message starts with `/`, and the caret is still in
 * that first word. Null once a space follows the name: what comes then is its arguments.
 */
export function findSlash(text: string, caret: number): { query: string } | null {
  if (!text.startsWith("/")) {
    return null;
  }
  const query = text.slice(1, caret);
  if (caret < 1 || query.length > MAX_QUERY || /\s/.test(query)) {
    return null;
  }
  return { query };
}

/** The first word of a message, when it is a command's name: `compact` of `/compact now`. */
export function slashName(text: string): string | null {
  return /^\/(\S+)/.exec(text)?.[1] ?? null;
}

/**
 * The commands for what was typed after the slash: those whose name begins with it, then
 * those that have it further in, each group in the order given.
 */
export function matchCommands(commands: readonly SlashCommand[], query: string): SlashCommand[] {
  const typed = query.toLowerCase();
  const begins = commands.filter((command) => command.name.toLowerCase().startsWith(typed));
  const holds = commands.filter(
    (command) => !begins.includes(command) && command.name.toLowerCase().includes(typed),
  );
  return [...begins, ...holds];
}

/** The message with the command's name written out, and where the caret goes after it. */
export function applySlash(text: string, name: string): { text: string; caret: number } {
  const rest = text.replace(/^\/\S*\s?/, "");
  const head = `/${name} `;
  return { text: `${head}${rest}`, caret: head.length };
}

/** `commands` with those of `over` first; a name both have is `over`'s. */
export function mergeCommands(
  over: readonly SlashCommand[],
  commands: readonly SlashCommand[],
): SlashCommand[] {
  const taken = new Set(over.map((command) => command.name));
  return [...over, ...commands.filter((command) => !taken.has(command.name))];
}
