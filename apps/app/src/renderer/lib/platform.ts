export const IS_MAC = navigator.platform.toLowerCase().startsWith("mac");

/** The modifier shown in shortcut hints. */
export const MOD_KEY = IS_MAC ? "⌘" : "Ctrl";
