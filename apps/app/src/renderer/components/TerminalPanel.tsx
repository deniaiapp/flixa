import "@xterm/xterm/css/xterm.css";
import { useContext, useEffect, useRef, useState } from "react";
import { actionForBinding, pressBinding, resolveKeybindings } from "../../shared/keybindings";
import { projectFolders, type Project } from "../../shared/types";
import { shortcutSuffix, useShortcut } from "../lib/keybindings";
import { IS_MAC } from "../lib/platform";
import { SettingsContext } from "../lib/settings";
import {
  closeTerminal,
  fitTerminal,
  focusTerminal,
  hideTerminal,
  openTerminal,
  setTerminalAppKeys,
  showTerminal,
  useTerminals,
} from "../lib/terminals";
import { useContextMenu } from "./ContextMenu";
import { PlusIcon, TerminalIcon, XIcon } from "./Icons";
import { folderLabels, openFolderOf } from "./OpenInMenu";
import { LayoutContext, iconButtonClass } from "./TopBar";

const HEIGHT_KEY = "flixa.terminal.height";
const MIN_HEIGHT = 120;
const DEFAULT_HEIGHT = 280;

/** The panel's height may take this much of the window, so the thread keeps some room. */
function maxHeight(): number {
  return Math.max(MIN_HEIGHT, Math.round(window.innerHeight * 0.7));
}

function loadHeight(): number {
  const saved = Number(localStorage.getItem(HEIGHT_KEY));
  return Number.isFinite(saved) && saved >= MIN_HEIGHT ? saved : DEFAULT_HEIGHT;
}

/** The top-bar button that shows or hides the terminal panel. */
export function TerminalButton() {
  const { terminalOpen, toggleTerminal } = useContext(LayoutContext);
  const keys = useShortcut("toggleTerminal");
  return (
    <button
      type="button"
      aria-label={terminalOpen ? "Hide terminal" : "Show terminal"}
      aria-pressed={terminalOpen}
      data-tooltip={`${terminalOpen ? "Hide" : "Show"} terminal${shortcutSuffix(keys)}`}
      onClick={toggleTerminal}
      className={`no-drag ${iconButtonClass} ${terminalOpen ? "bg-hover text-fg" : ""}`}
    >
      <TerminalIcon className="h-3.5 w-3.5" />
    </button>
  );
}

/**
 * Terminals under the thread: the user's shell in a folder of the project in view, one tab
 * each. The shells keep running while the panel is hidden or shows another project.
 */
export function TerminalPanel({
  project,
  onClose,
  onError,
}: {
  project: Project;
  onClose: () => void;
  onError: (error: unknown) => void;
}) {
  const terminals = useTerminals().filter((terminal) => terminal.projectId === project.id);
  const { keybindings } = useContext(SettingsContext);
  const openMenu = useContextMenu();
  const toggleKeys = useShortcut("toggleTerminal");
  const [height, setHeight] = useState(loadHeight);
  /** The tab picked in each project; the last terminal until one is. */
  const [picked, setPicked] = useState<Record<string, string>>({});
  const screenRef = useRef<HTMLDivElement>(null);
  const folders = projectFolders(project);
  const active =
    terminals.find((terminal) => terminal.id === picked[project.id]) ?? terminals.at(-1) ?? null;
  const activeId = active?.id ?? null;

  const start = (folder: string) => {
    openTerminal(project.id, folder).then(
      (info) => setPicked((current) => ({ ...current, [project.id]: info.id })),
      onError,
    );
  };

  // While the keyboard is in a terminal, keys go to the shell. On macOS the app's shortcuts
  // use Command, which a shell never gets; elsewhere they use Ctrl, which it needs (Ctrl+K,
  // Ctrl+N, Ctrl+O), so only the one that hides the panel stays the app's.
  useEffect(() => {
    const bindings = resolveKeybindings(keybindings);
    setTerminalAppKeys((event) => {
      const binding = pressBinding(event, IS_MAC);
      const action = binding ? actionForBinding(bindings, binding) : null;
      return IS_MAC ? action !== null : action === "toggleTerminal";
    });
  }, [keybindings]);

  useEffect(() => {
    const container = screenRef.current;
    if (!container || !activeId) {
      return;
    }
    showTerminal(activeId, container, true);
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => fitTerminal(activeId));
    });
    observer.observe(container);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      hideTerminal(activeId);
    };
  }, [activeId]);

  const resize = (event: React.PointerEvent<HTMLDivElement>) => {
    const handle = event.currentTarget;
    const startY = event.clientY;
    const startHeight = height;
    let latest = height;
    handle.setPointerCapture(event.pointerId);
    const onMove = (move: PointerEvent) => {
      latest = Math.min(maxHeight(), Math.max(MIN_HEIGHT, startHeight + startY - move.clientY));
      setHeight(latest);
    };
    const onUp = () => {
      handle.removeEventListener("pointermove", onMove);
      handle.removeEventListener("pointerup", onUp);
      handle.removeEventListener("pointercancel", onUp);
      localStorage.setItem(HEIGHT_KEY, String(latest));
    };
    handle.addEventListener("pointermove", onMove);
    handle.addEventListener("pointerup", onUp);
    handle.addEventListener("pointercancel", onUp);
  };

  const labels = folderLabels(folders);
  const tabClass =
    "group/tab flex h-6 max-w-44 shrink-0 items-center gap-1 rounded-md pr-0.5 pl-2 text-[12px]";

  return (
    <section
      aria-label="Terminal"
      className="relative flex shrink-0 flex-col border-t border-line bg-canvas"
      style={{ height: Math.min(height, maxHeight()) }}
    >
      <div
        role="separator"
        aria-orientation="horizontal"
        aria-label="Resize the terminal"
        aria-valuenow={Math.round(height)}
        aria-valuemin={MIN_HEIGHT}
        aria-valuemax={maxHeight()}
        tabIndex={0}
        onPointerDown={resize}
        onKeyDown={(event) => {
          const step = event.key === "ArrowUp" ? 24 : event.key === "ArrowDown" ? -24 : 0;
          if (step !== 0) {
            event.preventDefault();
            const next = Math.min(maxHeight(), Math.max(MIN_HEIGHT, height + step));
            setHeight(next);
            localStorage.setItem(HEIGHT_KEY, String(next));
          }
        }}
        className="absolute inset-x-0 -top-1 z-10 h-2 cursor-row-resize"
      />
      <header className="flex h-8 shrink-0 items-center gap-1 pr-1.5 pl-2">
        <div
          role="tablist"
          aria-label="Terminals"
          className="flex min-w-0 flex-1 gap-1 overflow-x-auto"
        >
          {terminals.map((terminal, index) => {
            const selected = terminal.id === activeId;
            const folder = labels[folders.indexOf(terminal.folder)];
            return (
              <div
                key={terminal.id}
                className={`${tabClass} ${selected ? "bg-hover text-fg" : "text-dim hover:bg-hover hover:text-fg"}`}
                onContextMenu={(event) =>
                  openMenu(event, [
                    { label: "Close terminal", onSelect: () => closeTerminal(terminal.id) },
                  ])
                }
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  data-tooltip={terminal.folder}
                  onClick={() => {
                    setPicked((current) => ({ ...current, [project.id]: terminal.id }));
                    focusTerminal(terminal.id);
                  }}
                  className="flex min-w-0 items-center gap-1.5"
                >
                  <span className="text-faint tabular-nums">{index + 1}</span>
                  <span className="truncate">
                    {terminal.title}
                    {folders.length > 1 && folder ? ` · ${folder}` : ""}
                  </span>
                </button>
                <button
                  type="button"
                  aria-label={`Close terminal ${index + 1}`}
                  data-tooltip="Close terminal (ends its shell)"
                  onClick={() => closeTerminal(terminal.id)}
                  className={`flex h-5 w-5 shrink-0 items-center justify-center rounded group-focus-within/tab:opacity-100 group-hover/tab:opacity-100 hover:bg-line-strong hover:text-fg ${
                    selected ? "" : "opacity-0"
                  }`}
                >
                  <XIcon className="h-3 w-3" />
                </button>
              </div>
            );
          })}
        </div>
        <button
          type="button"
          aria-label="New terminal"
          aria-haspopup={folders.length > 1 ? "menu" : undefined}
          data-tooltip={folders.length > 1 ? "New terminal in…" : "New terminal"}
          onClick={(event) => {
            // A project with several folders asks which one the shell starts in.
            if (folders.length > 1) {
              openMenu(
                event,
                folders.map((folder, index) => ({
                  label: `${labels[index]}${index === 0 ? " (main)" : ""}`,
                  onSelect: () => start(folder),
                })),
              );
            } else {
              start(project.path);
            }
          }}
          className={iconButtonClass}
        >
          <PlusIcon className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          aria-label="Hide terminal"
          data-tooltip={`Hide terminal${shortcutSuffix(toggleKeys)}\nIts shells keep running.`}
          onClick={onClose}
          className={iconButtonClass}
        >
          <XIcon className="h-3.5 w-3.5" />
        </button>
      </header>
      {active ? (
        // Keyed: the terminal draws in this element itself, so React must not reuse it.
        <div key="screen" ref={screenRef} className="min-h-0 flex-1 overflow-hidden pb-1 pl-3" />
      ) : (
        <div
          key="empty"
          className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 text-[13px] text-dim"
        >
          No terminal is open in {project.name}.
          <button
            type="button"
            onClick={() => start(openFolderOf(project))}
            className="h-7 rounded-md border border-line-strong px-2.5 text-[12px] text-fg hover:bg-hover"
          >
            New terminal
          </button>
        </div>
      )}
    </section>
  );
}
