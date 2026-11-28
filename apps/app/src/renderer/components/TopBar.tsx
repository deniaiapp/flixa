import { createContext, useContext, type ReactNode } from "react";
import { shortcutSuffix, useShortcut } from "../lib/keybindings";
import { PanelLeftIcon } from "./Icons";

interface Layout {
  sidebarOpen: boolean;
  toggleSidebar: () => void;
}

export const LayoutContext = createContext<Layout>({
  sidebarOpen: true,
  toggleSidebar: () => undefined,
});

export const iconButtonClass =
  "flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-dim hover:bg-hover hover:text-fg disabled:opacity-40";

/** The bar above each view. It is also the window's title bar, so it drags the window. */
export function TopBar({
  children,
  actions,
}: {
  children?: ReactNode;
  /** Shown at the right edge, before the window's caption buttons. */
  actions?: ReactNode;
}) {
  const { sidebarOpen, toggleSidebar } = useContext(LayoutContext);
  const sidebarKeys = useShortcut("toggleSidebar");
  return (
    <header
      className={`drag-region titlebar-inset flex h-11 shrink-0 items-center gap-2 border-b border-line pl-3 ${
        sidebarOpen ? "" : "[.platform-darwin_&]:pl-20"
      }`}
    >
      <button
        type="button"
        onClick={toggleSidebar}
        aria-label={sidebarOpen ? "Hide sidebar" : "Show sidebar"}
        aria-pressed={sidebarOpen}
        title={`${sidebarOpen ? "Hide" : "Show"} sidebar${shortcutSuffix(sidebarKeys)}`}
        className={iconButtonClass}
      >
        <PanelLeftIcon />
      </button>
      <div className="flex min-w-0 flex-1 items-center gap-2">{children}</div>
      {actions}
    </header>
  );
}
