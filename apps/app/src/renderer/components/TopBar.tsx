import { createContext, useContext, type ReactNode } from "react";
import { useMessages } from "../lib/i18n";
import { shortcutSuffix, useShortcut } from "../lib/keybindings";
import { chromeMessages } from "../messages/chrome";
import { PanelLeftIcon } from "./Icons";

interface Layout {
  sidebarOpen: boolean;
  toggleSidebar: () => void;
  /** The terminal panel under the main pane is shown. */
  terminalOpen: boolean;
  toggleTerminal: () => void;
}

export const LayoutContext = createContext<Layout>({
  sidebarOpen: true,
  toggleSidebar: () => undefined,
  terminalOpen: false,
  toggleTerminal: () => undefined,
});

export const iconButtonClass =
  "flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-dim hover:bg-hover hover:text-fg disabled:opacity-40";

/**
 * The bar above each view. It is also the window's title bar, so it drags the window.
 *
 * It is a container (`topbar`) for what it holds: in a narrow pane the usage meters drop
 * their bars (`@max-[40rem]/topbar`), then they and the project's name go
 * (`@max-[26rem]/topbar`), so the title and the buttons keep their room.
 */
export function TopBar({
  children,
  actions,
  secondary = false,
}: {
  children?: ReactNode;
  /** Shown at the right edge, before the window's caption buttons. */
  actions?: ReactNode;
  /** The bar of the pane beside the main one: the sidebar's button stays with the main pane. */
  secondary?: boolean;
}) {
  const { sidebarOpen, toggleSidebar } = useContext(LayoutContext);
  const sidebarKeys = useShortcut("toggleSidebar");
  const t = useMessages(chromeMessages);
  const sidebarLabel = t(sidebarOpen ? "hideSidebar" : "showSidebar");
  return (
    <header
      className={`@container/topbar drag-region titlebar-inset flex h-11 shrink-0 items-center gap-2 border-b border-line pl-3 ${
        sidebarOpen || secondary ? "" : "[.platform-darwin_&]:pl-20"
      }`}
    >
      {secondary ? null : (
        <button
          type="button"
          onClick={toggleSidebar}
          aria-label={sidebarLabel}
          aria-pressed={sidebarOpen}
          data-tooltip={`${sidebarLabel}${shortcutSuffix(sidebarKeys)}`}
          className={iconButtonClass}
        >
          <PanelLeftIcon />
        </button>
      )}
      {/* Clipped, so that in a narrow pane a long title never runs under the actions. */}
      <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">{children}</div>
      {actions}
    </header>
  );
}
