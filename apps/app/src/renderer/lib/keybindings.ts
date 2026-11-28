import { useContext } from "react";
import { formatBinding, resolveKeybindings, type KeyActionId } from "../../shared/keybindings";
import { IS_MAC } from "./platform";
import { SettingsContext } from "./settings";

/** An action's shortcut as shown in hints and tooltips; undefined when it is turned off. */
export function useShortcut(action: KeyActionId): string | undefined {
  const { keybindings } = useContext(SettingsContext);
  const binding = resolveKeybindings(keybindings)[action];
  return binding ? formatBinding(binding, IS_MAC) : undefined;
}

/** ` (Ctrl+B)` for the end of a tooltip, or nothing for a shortcut that is turned off. */
export function shortcutSuffix(shortcut: string | undefined): string {
  return shortcut ? ` (${shortcut})` : "";
}
