import { describe, expect, it } from "vitest";
import {
  actionForBinding,
  assignBinding,
  bindingProblem,
  formatBinding,
  isBinding,
  pressBinding,
  resolveKeybindings,
  type KeyPress,
} from "./keybindings";

function press(key: string, code: string, modifiers: Partial<KeyPress> = {}): KeyPress {
  return {
    key,
    code,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    ...modifiers,
  };
}

describe("pressBinding", () => {
  it("names letters by what they type and punctuation by its place", () => {
    expect(pressBinding(press("n", "KeyN", { ctrlKey: true }), false)).toBe("Mod+N");
    // Shift changes what the bracket key types; its binding stays the same.
    expect(pressBinding(press("{", "BracketLeft", { ctrlKey: true, shiftKey: true }), false)).toBe(
      "Mod+Shift+BracketLeft",
    );
    expect(pressBinding(press(",", "Comma", { ctrlKey: true }), false)).toBe("Mod+Comma");
    expect(pressBinding(press("!", "Digit1", { altKey: true, shiftKey: true }), false)).toBe(
      "Alt+Shift+1",
    );
    expect(pressBinding(press("F5", "F5"), false)).toBe("F5");
    expect(pressBinding(press("ArrowUp", "ArrowUp", { altKey: true }), false)).toBe("Alt+ArrowUp");
  });

  it("reads Command as Mod on macOS, where Ctrl is a key of its own", () => {
    expect(pressBinding(press("k", "KeyK", { metaKey: true }), true)).toBe("Mod+K");
    expect(pressBinding(press("k", "KeyK", { ctrlKey: true }), true)).toBe("Ctrl+K");
    // The Windows key is not a modifier of this app.
    expect(pressBinding(press("k", "KeyK", { metaKey: true }), false)).toBe("K");
  });

  it("is nothing for a modifier on its own", () => {
    expect(pressBinding(press("Control", "ControlLeft", { ctrlKey: true }), false)).toBeNull();
    expect(pressBinding(press("Shift", "ShiftLeft", { shiftKey: true }), false)).toBeNull();
  });
});

describe("bindingProblem", () => {
  it("accepts a combination with Ctrl/Command or Alt, and function keys", () => {
    for (const binding of ["Mod+N", "Alt+ArrowUp", "Mod+Shift+BracketLeft", "F5", "Shift+F5"]) {
      expect(bindingProblem(binding)).toBeNull();
      expect(isBinding(binding)).toBe(true);
    }
  });

  it("refuses what would fire while typing, and the editing shortcuts", () => {
    for (const binding of ["N", "Shift+N", "Enter", "Mod+C", "Mod+V", "Mod+Shift+Z"]) {
      expect(bindingProblem(binding)).not.toBeNull();
      expect(isBinding(binding)).toBe(false);
    }
    expect(isBinding("Mod+<script>")).toBe(false);
    expect(isBinding(42)).toBe(false);
  });
});

describe("the user's bindings", () => {
  it("fall back to the defaults, and null turns a shortcut off", () => {
    const bindings = resolveKeybindings({ newThread: "Alt+N", toggleDiff: null });
    expect(bindings.newThread).toBe("Alt+N");
    expect(bindings.toggleDiff).toBeNull();
    expect(bindings.commandPalette).toBe("Mod+K");
    expect(actionForBinding(bindings, "Alt+N")).toBe("newThread");
    expect(actionForBinding(bindings, "Mod+N")).toBeNull();
    expect(actionForBinding(bindings, "Mod+D")).toBeNull();
  });

  it("move a combination from the action that had it", () => {
    // Mod+K was the palette's: it goes to the new thread, and the palette has none.
    const moved = assignBinding({}, "newThread", "Mod+K");
    expect(moved).toEqual({ newThread: "Mod+K", commandPalette: null });
    // Setting it back to the default keeps nothing for it.
    expect(assignBinding(moved, "newThread", "Mod+N")).toEqual({ commandPalette: null });
    expect(assignBinding({ commandPalette: null }, "commandPalette", "Mod+K")).toEqual({});
  });
});

describe("formatBinding", () => {
  it("writes the keys the way each platform does", () => {
    expect(formatBinding("Mod+Shift+BracketLeft", false)).toBe("Ctrl+Shift+[");
    expect(formatBinding("Mod+Shift+BracketLeft", true)).toBe("⌘⇧[");
    expect(formatBinding("Mod+Comma", false)).toBe("Ctrl+,");
    expect(formatBinding("Alt+ArrowUp", true)).toBe("⌥↑");
    expect(formatBinding("F5", false)).toBe("F5");
  });
});
