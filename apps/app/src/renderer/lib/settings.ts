import { createContext, useContext } from "react";
import {
  DEFAULT_SETTINGS,
  providerLabelOf,
  type ChatWidth,
  type ProviderId,
  type Settings,
} from "../../shared/types";
import type { SettingsMessageKey } from "../messages/settings";

/** The app's settings, for components that only read them. */
export const SettingsContext = createContext<Settings>(DEFAULT_SETTINGS);

/**
 * What a provider is called now. Threads and replies save the name their provider had, which
 * is `saved`: it is shown only for a provider that is no longer in Settings.
 */
export function useProviderLabel(): (id: ProviderId, saved?: string) => string {
  const settings = useContext(SettingsContext);
  return (id, saved) => providerLabelOf(settings, id) ?? saved ?? id;
}

/** `--chat-width`: the message column and message box are at most this wide. */
export const CHAT_WIDTH_VALUES: Readonly<Record<ChatWidth, string>> = {
  narrow: "40rem",
  normal: "48rem",
  wide: "64rem",
};

/** The tabs of Settings in order; `label` is a key of `settingsMessages`. */
export const SETTINGS_TABS = [
  { id: "general", label: "tabGeneral" },
  { id: "chat", label: "tabChat" },
  { id: "keyboard", label: "tabKeyboard" },
  { id: "git", label: "tabGit" },
  { id: "providers", label: "tabProviders" },
  { id: "remote", label: "tabRemote" },
  { id: "updates", label: "tabUpdates" },
  { id: "licenses", label: "tabLicenses" },
  { id: "about", label: "tabAbout" },
] as const satisfies ReadonlyArray<{ id: string; label: SettingsMessageKey }>;

export type SettingsTabId = (typeof SETTINGS_TABS)[number]["id"];

export function isSettingsTabId(value: unknown): value is SettingsTabId {
  return SETTINGS_TABS.some((tab) => tab.id === value);
}

/** Where the tab last open is kept. */
export const SETTINGS_TAB_KEY = "flixa.settings.tab";
/** Sent to the window when something else than a click on a tab picks one. */
export const SETTINGS_TAB_EVENT = "flixa:settings-tab";

/** Have Settings show a tab, whether it is open now or is opened next. */
export function showSettingsTab(tab: SettingsTabId): void {
  localStorage.setItem(SETTINGS_TAB_KEY, tab);
  window.dispatchEvent(new Event(SETTINGS_TAB_EVENT));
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
