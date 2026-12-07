export const IS_MAC = navigator.platform.toLowerCase().startsWith("mac");

/** The page runs in a browser on a paired device (remote access), not in the app's window. */
export const IS_REMOTE = (window as { flixa?: { remote?: boolean } }).flixa?.remote === true;

/**
 * A touch screen with no mouse (a phone or tablet): a menu does not put the focus in its
 * search box there, since that opens the on-screen keyboard over the list.
 */
export function isTouchScreen(): boolean {
  return window.matchMedia("(hover: none) and (pointer: coarse)").matches;
}

/** A phone-sized window: the sidebar is a drawer over the view. */
export function isNarrowScreen(): boolean {
  return window.matchMedia("(max-width: 640px)").matches;
}

/** The modifier shown in shortcut hints. */
export const MOD_KEY = IS_MAC ? "⌘" : "Ctrl";
