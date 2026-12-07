/**
 * The app's keyboard shortcuts and how one is written down.
 *
 * A binding is its modifiers in a fixed order and a key, joined with `+`: `Mod+Shift+N`.
 * `Mod` is Command on macOS and Ctrl elsewhere, so one saved binding works on both; `Ctrl`
 * only appears on macOS, where it is a key of its own. Letters and digits are named by what
 * they type (so a shortcut follows the keyboard layout), named keys by their name (`Enter`,
 * `F5`), and punctuation by its place on the keyboard (`BracketLeft`), since what it types
 * changes with Shift.
 */

/**
 * `label` is the action's name in English. Where a person reads it, it is translated by the
 * action's id (`keyActionMessages` in the renderer's `messages/keyboard.ts`).
 */
export const KEY_ACTIONS = [
  { id: "newThread", label: "New thread", default: "Mod+N" },
  { id: "commandPalette", label: "Search threads and commands", default: "Mod+K" },
  { id: "toggleSidebar", label: "Show or hide the sidebar", default: "Mod+B" },
  { id: "toggleDiff", label: "Show or hide the changes panel", default: "Mod+D" },
  { id: "openProject", label: "Open the project in the editor", default: "Mod+O" },
  { id: "toggleTerminal", label: "Show or hide the terminal", default: "Mod+J" },
  { id: "openTerminal", label: "Open the system's terminal in the project", default: "Mod+T" },
  { id: "openSettings", label: "Open Settings", default: "Mod+Comma" },
  { id: "previousThread", label: "Go to the previous thread", default: "Mod+Shift+BracketLeft" },
  { id: "nextThread", label: "Go to the next thread", default: "Mod+Shift+BracketRight" },
] as const;

export type KeyActionId = (typeof KEY_ACTIONS)[number]["id"];

/** The user's changes: a binding of their own, or null for a shortcut they turned off. */
export type KeybindingOverrides = Partial<Record<KeyActionId, string | null>>;

const MODIFIERS = ["Mod", "Ctrl", "Alt", "Shift"] as const;

/** Punctuation keys by their `KeyboardEvent.code`, and what a US keyboard prints on them. */
const PUNCTUATION: Readonly<Record<string, string>> = {
  Backquote: "`",
  Minus: "-",
  Equal: "=",
  BracketLeft: "[",
  BracketRight: "]",
  Backslash: "\\",
  Semicolon: ";",
  Quote: "'",
  Comma: ",",
  Period: ".",
  Slash: "/",
};

const NAMED_KEYS: Readonly<Record<string, string>> = {
  ArrowUp: "↑",
  ArrowDown: "↓",
  ArrowLeft: "←",
  ArrowRight: "→",
  " ": "Space",
  Escape: "Esc",
};

/** Editing shortcuts of every text box; taking one would break typing. */
const RESERVED = new Set(["Mod+A", "Mod+C", "Mod+V", "Mod+X", "Mod+Z", "Mod+Y", "Mod+Shift+Z"]);

export function isKeyActionId(value: unknown): value is KeyActionId {
  return KEY_ACTIONS.some((action) => action.id === value);
}

/** The part of a key press a binding needs. A `KeyboardEvent` fits. */
export interface KeyPress {
  key: string;
  code: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

/** The key's name in a binding; null for a modifier on its own or a key with no name. */
function keyName(press: KeyPress): string | null {
  if (
    ["Control", "Meta", "Alt", "Shift", "AltGraph", "Dead", "Process", "Unidentified"].includes(
      press.key,
    )
  ) {
    return null;
  }
  if (/^[a-z]$/i.test(press.key)) {
    return press.key.toUpperCase();
  }
  const digit = /^(?:Digit|Numpad)(\d)$/.exec(press.code);
  if (digit) {
    return digit[1] ?? null;
  }
  if (press.code in PUNCTUATION) {
    return press.code;
  }
  if (press.key === " ") {
    return "Space";
  }
  // Named keys (Enter, ArrowUp, F5). A single other character is a letter of another script
  // or a symbol this app has no stable name for.
  return press.key.length > 1 ? press.key : null;
}

/** The binding a key press stands for; null when it is only modifiers. */
export function pressBinding(press: KeyPress, isMac: boolean): string | null {
  const key = keyName(press);
  if (!key) {
    return null;
  }
  const held: Record<(typeof MODIFIERS)[number], boolean> = {
    Mod: isMac ? press.metaKey : press.ctrlKey,
    Ctrl: isMac && press.ctrlKey,
    Alt: press.altKey,
    Shift: press.shiftKey,
  };
  return [...MODIFIERS.filter((modifier) => held[modifier]), key].join("+");
}

/**
 * The reasons a binding cannot be a shortcut, each with its sentence in English. Where a
 * person reads one, it is translated by its name (`bindingProblemMessages` in the
 * renderer's `messages/keyboard.ts`).
 */
const BINDING_PROBLEMS = {
  notCombination: "That is not a key combination.",
  editsText: "That combination edits text (copy, paste, undo, select all).",
  needsModifier: "Add Ctrl, Command, or Alt, so it does not fire while you type.",
  movesAround: "That key moves around the app.",
} as const;

export type BindingProblem = keyof typeof BINDING_PROBLEMS;

/**
 * Why a binding cannot be a shortcut; null when it can. A shortcut needs Ctrl/Command or
 * Alt (or is a function key), or it would fire while typing.
 */
export function bindingProblemKind(binding: string): BindingProblem | null {
  const parts = binding.split("+");
  const key = parts.at(-1) ?? "";
  const modifiers = parts.slice(0, -1);
  if (!key || modifiers.some((modifier) => !MODIFIERS.includes(modifier as never))) {
    return "notCombination";
  }
  if (RESERVED.has(binding)) {
    return "editsText";
  }
  const functionKey = /^F\d{1,2}$/.test(key);
  if (!functionKey && !modifiers.some((modifier) => modifier !== "Shift")) {
    return "needsModifier";
  }
  if (
    ["Tab", "Enter", "Escape"].includes(key) &&
    modifiers.every((modifier) => modifier === "Shift")
  ) {
    return "movesAround";
  }
  return null;
}

/** `bindingProblemKind` as a sentence in English; null when the binding can be a shortcut. */
export function bindingProblem(binding: string): string | null {
  const kind = bindingProblemKind(binding);
  return kind ? BINDING_PROBLEMS[kind] : null;
}

/** Whether a saved value is a binding this app could have written. */
export function isBinding(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= 40 &&
    /^(?:(?:Mod|Ctrl|Alt|Shift)\+)*[A-Za-z0-9]+$/.test(value) &&
    bindingProblem(value) === null
  );
}

/** Every action's binding: the user's own where there is one, else the default. */
export function resolveKeybindings(
  overrides: KeybindingOverrides,
): Record<KeyActionId, string | null> {
  return Object.fromEntries(
    KEY_ACTIONS.map((action) => {
      const own = overrides[action.id];
      return [action.id, own === undefined ? action.default : own];
    }),
  ) as Record<KeyActionId, string | null>;
}

/** The action a binding runs, if any. */
export function actionForBinding(
  bindings: Readonly<Record<KeyActionId, string | null>>,
  binding: string,
): KeyActionId | null {
  return KEY_ACTIONS.find((action) => bindings[action.id] === binding)?.id ?? null;
}

/**
 * The overrides after giving `action` a binding (null turns its shortcut off). Another
 * action that had the binding loses it, so no combination runs two things. Values equal to
 * the default are not kept, so a later change of a default reaches the user.
 */
export function assignBinding(
  overrides: KeybindingOverrides,
  action: KeyActionId,
  binding: string | null,
): KeybindingOverrides {
  const next: Record<string, string | null> = {
    ...resolveKeybindings(overrides),
    [action]: binding,
  };
  if (binding !== null) {
    for (const other of KEY_ACTIONS) {
      if (other.id !== action && next[other.id] === binding) {
        next[other.id] = null;
      }
    }
  }
  return Object.fromEntries(
    KEY_ACTIONS.flatMap((item) =>
      next[item.id] === item.default ? [] : [[item.id, next[item.id] ?? null]],
    ),
  );
}

/** A binding as shown to the user: `Ctrl+Shift+[`, or `⌘⇧[` on macOS. */
export function formatBinding(binding: string, isMac: boolean): string {
  const parts = binding.split("+");
  const rawKey = parts.at(-1) ?? "";
  const key = PUNCTUATION[rawKey] ?? NAMED_KEYS[rawKey] ?? rawKey;
  const symbols: Record<string, string> = isMac
    ? { Mod: "⌘", Ctrl: "⌃", Alt: "⌥", Shift: "⇧" }
    : { Mod: "Ctrl", Ctrl: "Ctrl", Alt: "Alt", Shift: "Shift" };
  const modifiers = parts.slice(0, -1).map((modifier) => symbols[modifier] ?? modifier);
  return isMac ? `${modifiers.join("")}${key}` : [...modifiers, key].join("+");
}
