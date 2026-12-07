import { FitAddon } from "@xterm/addon-fit";
import { Terminal, type ITheme } from "@xterm/xterm";
import { useSyncExternalStore } from "react";
import type { TerminalEvent, TerminalInfo } from "../../shared/types";
import { api } from "./api";
import { IS_MAC } from "./platform";

/**
 * The terminal panel's shells as this window shows them. A shell runs in the main process;
 * its screen (an xterm.js terminal and the element it draws in) is kept here, outside of
 * React, so it keeps its scrollback while the panel is closed or shows another project.
 */
interface Screen {
  info: TerminalInfo;
  term: Terminal;
  fit: FitAddon;
  element: HTMLDivElement;
  /** `term.open` was called: that needs the element to be in the page. */
  opened: boolean;
  /** Events held back until what the shell wrote before them (`readTerminal`) is in. */
  held: Extract<TerminalEvent, { kind: "data" }>[] | null;
}

const DEFAULT_SIZE = { cols: 80, rows: 24 };

const screens = new Map<string, Screen>();
let list: TerminalInfo[] = [];
const listeners = new Set<() => void>();
/** Says which key presses are the app's own, and so not for the shell. */
let appKeys: (event: KeyboardEvent) => boolean = () => false;
let started = false;

function publish(): void {
  list = [...screens.values()].map((screen) => screen.info);
  for (const listener of listeners) {
    listener();
  }
}

/** Colors of the sixteen ANSI names, picked to read on the app's two backgrounds. */
const ANSI: Record<"light" | "dark", ITheme> = {
  dark: {
    black: "#2e2e33",
    red: "#f47067",
    green: "#57ab5a",
    yellow: "#c69026",
    blue: "#539bf5",
    magenta: "#b083f0",
    cyan: "#39c5cf",
    white: "#c9c9d1",
    brightBlack: "#6d6d76",
    brightRed: "#ff938a",
    brightGreen: "#6bc46d",
    brightYellow: "#daaa3f",
    brightBlue: "#6cb6ff",
    brightMagenta: "#dcbdfb",
    brightCyan: "#56d4dd",
    brightWhite: "#ededf0",
  },
  light: {
    black: "#1a1a1c",
    red: "#cf222e",
    green: "#116329",
    yellow: "#7d4e00",
    blue: "#0969da",
    magenta: "#8250df",
    cyan: "#1b7c83",
    white: "#62626a",
    brightBlack: "#8f8f97",
    brightRed: "#a40e26",
    brightGreen: "#1a7f37",
    brightYellow: "#633c01",
    brightBlue: "#218bff",
    brightMagenta: "#a475f9",
    brightCyan: "#3192aa",
    brightWhite: "#3a3a40",
  },
};

/** The terminal's colors, from the app's own (`styles.css`) for the theme in use. */
function currentTheme(): ITheme {
  const root = document.documentElement;
  const style = getComputedStyle(root);
  const color = (name: string) => style.getPropertyValue(name).trim();
  return {
    ...ANSI[root.classList.contains("dark") ? "dark" : "light"],
    background: color("--bg"),
    foreground: color("--fg"),
    cursor: color("--fg"),
    cursorAccent: color("--bg"),
    selectionBackground: "#ff6a3d55",
  };
}

function copySelection(term: Terminal): void {
  const text = term.getSelection();
  if (text) {
    void api.copyText(text);
    term.clearSelection();
  }
}

function addScreen(info: TerminalInfo): Screen {
  const term = new Terminal({
    cols: DEFAULT_SIZE.cols,
    rows: DEFAULT_SIZE.rows,
    fontFamily: codeFont(),
    fontSize: codeFontSize(),
    lineHeight: 1.25,
    cursorBlink: true,
    scrollback: 5000,
    theme: currentTheme(),
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  const element = document.createElement("div");
  element.className = "h-full w-full";
  const screen: Screen = { info, term, fit, element, opened: false, held: [] };
  screens.set(info.id, screen);

  term.onData((data) => {
    api.writeTerminal(info.id, data).catch(() => undefined);
  });
  term.onResize(({ cols, rows }) => {
    api.resizeTerminal(info.id, cols, rows).catch(() => undefined);
  });
  term.attachCustomKeyEventHandler((event) => {
    if (event.type !== "keydown") {
      return true;
    }
    // The app's own shortcuts stay the app's; the page's listener takes them.
    if (appKeys(event)) {
      return false;
    }
    if (IS_MAC || !event.ctrlKey || event.altKey) {
      return true;
    }
    const key = event.key.toLowerCase();
    // Ctrl+C copies a selection and interrupts without one; Ctrl+Shift+C always copies.
    if (key === "c" && (event.shiftKey || term.hasSelection())) {
      copySelection(term);
      event.preventDefault();
      return false;
    }
    // Left to the page, Ctrl+V pastes into the terminal's own text box.
    return key !== "v";
  });

  // What the shell wrote before this window knew of it, then the events since.
  api.readTerminal(info.id).then(
    ({ data, end }) => {
      term.write(data);
      for (const event of screen.held ?? []) {
        if (event.offset + event.data.length > end) {
          term.write(event.data.slice(Math.max(0, end - event.offset)));
        }
      }
      screen.held = null;
    },
    () => {
      screen.held = null;
    },
  );
  return screen;
}

function removeScreen(id: string): void {
  const screen = screens.get(id);
  if (screen) {
    screens.delete(id);
    screen.term.dispose();
    screen.element.remove();
    publish();
  }
}

function onEvent(event: TerminalEvent): void {
  if (event.kind === "exit") {
    removeScreen(event.id);
    return;
  }
  // A terminal this window has not heard of yet is read whole when it is added.
  const screen = screens.get(event.id);
  if (!screen) {
    return;
  }
  if (screen.held) {
    screen.held.push(event);
  } else {
    screen.term.write(event.data);
  }
}

/** The font list of code, as the font setting left it (`lib/fonts.ts`). */
function codeFont(): string {
  return getComputedStyle(document.documentElement).getPropertyValue("--app-font-mono").trim();
}

/** The text size of code in pixels, as the setting left it (`useTextSizes`). */
function codeFontSize(): number {
  const size = Number.parseFloat(
    getComputedStyle(document.documentElement).getPropertyValue("--code-font-size"),
  );
  return Number.isFinite(size) && size > 0 ? size : 12.5;
}

/** Start following the main process's terminals. Safe to call again. */
function start(): void {
  if (started) {
    return;
  }
  started = true;
  api.onTerminalEvent(onEvent);
  // The theme is a class on the root element, the code font and its size properties in its
  // style.
  new MutationObserver(() => {
    const theme = currentTheme();
    const font = codeFont();
    const size = codeFontSize();
    for (const screen of screens.values()) {
      screen.term.options.theme = theme;
      if (screen.term.options.fontFamily !== font || screen.term.options.fontSize !== size) {
        screen.term.options.fontFamily = font;
        screen.term.options.fontSize = size;
        // Other letters have other widths: as many columns as fit now.
        fitTerminal(screen.info.id);
      }
    }
  }).observe(document.documentElement, { attributes: true, attributeFilter: ["class", "style"] });
  // Shells that outlived an earlier window (macOS keeps the app open without one).
  void api.listTerminals().then((running) => {
    for (const info of running) {
      if (!screens.has(info.id)) {
        addScreen(info);
      }
    }
    publish();
  });
}

function subscribe(listener: () => void): () => void {
  start();
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Every terminal that is running, oldest first. */
export function useTerminals(): TerminalInfo[] {
  return useSyncExternalStore(subscribe, () => list);
}

/** Whether a project has a terminal running, as far as this window knows. */
export function hasTerminal(projectId: string): boolean {
  return list.some((terminal) => terminal.projectId === projectId);
}

/** Start a shell in a folder of the project; resolves to its terminal. */
export async function openTerminal(projectId: string, folder: string): Promise<TerminalInfo> {
  start();
  const info = await api.openTerminal(projectId, DEFAULT_SIZE, folder);
  addScreen(info);
  publish();
  return info;
}

/** End a terminal's shell. Its tab goes when the main process says it ended. */
export function closeTerminal(id: string): void {
  api.closeTerminal(id).catch(() => removeScreen(id));
}

/** Put a terminal's screen into `container`, sized to it, and give it the keyboard. */
export function showTerminal(id: string, container: HTMLElement, focus: boolean): void {
  const screen = screens.get(id);
  if (!screen) {
    return;
  }
  if (screen.element.parentElement !== container) {
    container.replaceChildren(screen.element);
  }
  if (!screen.opened) {
    screen.opened = true;
    screen.term.open(screen.element);
  }
  fitTerminal(id);
  if (focus) {
    screen.term.focus();
  }
}

/** Take a terminal's screen out of the page; it keeps what it shows. */
export function hideTerminal(id: string): void {
  screens.get(id)?.element.remove();
}

/** Size a terminal to the room its element has now. */
export function fitTerminal(id: string): void {
  const screen = screens.get(id);
  // Without a size (the panel is hidden) there is nothing to fit to.
  if (screen?.opened && screen.element.clientWidth > 0 && screen.element.clientHeight > 0) {
    screen.fit.fit();
  }
}

export function focusTerminal(id: string): void {
  screens.get(id)?.term.focus();
}

/** Tell the terminals which key presses belong to the app (see `TerminalPanel`). */
export function setTerminalAppKeys(isAppKey: (event: KeyboardEvent) => boolean): void {
  appKeys = isAppKey;
}
