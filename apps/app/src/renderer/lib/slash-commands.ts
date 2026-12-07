import { createContext, useContext, useEffect, useState } from "react";
import type { KeyActionId } from "../../shared/keybindings";
import type { AgentCommand, ProviderId } from "../../shared/types";
import { GitContext } from "../components/GitControls";
import { chromeMessages } from "../messages/chrome";
import { api } from "./api";
import { useMessages } from "./i18n";
import { useShortcut } from "./keybindings";
import { mergeCommands, type SlashCommand } from "./slash";

/**
 * Runs one of the app's actions (the ones keyboard shortcuts run); false when it does not
 * apply now. `App` provides it, so the message box can run them as slash commands.
 */
export const ActionContext = createContext<(action: KeyActionId) => boolean>(() => false);

/**
 * The app's own slash commands: a name, the message that says what it does, and the action
 * it runs.
 */
const APP_COMMANDS: ReadonlyArray<{
  name: string;
  description: keyof typeof chromeMessages.en;
  action: KeyActionId;
}> = [
  { name: "new", description: "slashNew", action: "newThread" },
  { name: "terminal", description: "slashTerminal", action: "toggleTerminal" },
  { name: "diff", description: "slashDiff", action: "toggleDiff" },
  { name: "open", description: "slashOpen", action: "openProject" },
  { name: "search", description: "slashSearch", action: "commandPalette" },
  { name: "settings", description: "slashSettings", action: "openSettings" },
];

/** What the agent's commands were last time, so the menu has them at once. */
const cache = new Map<string, AgentCommand[]>();

/** The commands of the agent behind a provider, for the project in view; none while unread. */
function useAgentCommands(
  provider: ProviderId,
  projectId: string | undefined,
  version: unknown,
): AgentCommand[] {
  const key = `${provider}\n${projectId ?? ""}`;
  const [read, setRead] = useState<{ key: string; commands: AgentCommand[] } | null>(null);
  useEffect(() => {
    let cancelled = false;
    api.listCommands(provider, projectId).then(
      (commands) => {
        cache.set(key, commands);
        if (!cancelled) setRead({ key, commands });
      },
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, [provider, projectId, key, version]);
  return read?.key === key ? read.commands : (cache.get(key) ?? []);
}

/**
 * The slash commands of a message box: the app's own, then those of the thread's agent.
 * `version`: change it to read the agent's again (its sign-in or settings changed).
 */
export function useSlashCommands(
  provider: ProviderId,
  projectId: string | undefined,
  version: unknown = 0,
): SlashCommand[] {
  const t = useMessages(chromeMessages);
  const runAction = useContext(ActionContext);
  const isRepo = useContext(GitContext).status?.isRepo === true;
  const shortcuts: Partial<Record<KeyActionId, string | undefined>> = {
    newThread: useShortcut("newThread"),
    toggleTerminal: useShortcut("toggleTerminal"),
    toggleDiff: useShortcut("toggleDiff"),
    openProject: useShortcut("openProject"),
    commandPalette: useShortcut("commandPalette"),
    openSettings: useShortcut("openSettings"),
  };
  const agent = useAgentCommands(provider, projectId, version);
  const app = APP_COMMANDS
    // The changes panel is a repository's.
    .filter((command) => command.action !== "toggleDiff" || isRepo)
    .map((command) => ({
      name: command.name,
      description: t(command.description),
      shortcut: shortcuts[command.action],
      run: () => void runAction(command.action),
    }));
  return mergeCommands(
    app,
    agent.map(({ name, description, argumentHint }) => ({ name, description, argumentHint })),
  );
}
