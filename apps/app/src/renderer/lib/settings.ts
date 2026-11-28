import { createContext } from "react";
import { DEFAULT_SETTINGS, type ChatWidth, type Settings } from "../../shared/types";

/** The app's settings, for components that only read them. */
export const SettingsContext = createContext<Settings>(DEFAULT_SETTINGS);

/** `--chat-width`: the message column and message box are at most this wide. */
export const CHAT_WIDTH_VALUES: Readonly<Record<ChatWidth, string>> = {
  narrow: "40rem",
  normal: "48rem",
  wide: "64rem",
};

export const SETTINGS_TABS = [
  { id: "general", label: "General" },
  { id: "chat", label: "Chat" },
  { id: "keyboard", label: "Keyboard" },
  { id: "git", label: "Git" },
  { id: "providers", label: "Providers" },
  { id: "licenses", label: "Licenses" },
  { id: "about", label: "About" },
] as const;

export type SettingsTabId = (typeof SETTINGS_TABS)[number]["id"];

export function isSettingsTabId(value: unknown): value is SettingsTabId {
  return SETTINGS_TABS.some((tab) => tab.id === value);
}

/** The tab an arrow, Home, or End key moves to from `current`; null for other keys. */
export function nextSettingsTab(current: SettingsTabId, key: string): SettingsTabId | null {
  const index = SETTINGS_TABS.findIndex((tab) => tab.id === current);
  const last = SETTINGS_TABS.length - 1;
  const target =
    key === "ArrowRight"
      ? (index + 1) % SETTINGS_TABS.length
      : key === "ArrowLeft"
        ? (index + last) % SETTINGS_TABS.length
        : key === "Home"
          ? 0
          : key === "End"
            ? last
            : -1;
  return SETTINGS_TABS[target]?.id ?? null;
}
