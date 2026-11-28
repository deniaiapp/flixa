import { useEffect, useRef, useState } from "react";

/** How long a menu or dialog takes to leave: the `pop-out` and `fade-out` animations in styles.css. */
export const EXIT_MS = 100;

/** How long to wait for the way out; nothing is played where the user asked for less motion. */
export function exitDelay(): number {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : EXIT_MS;
}

/**
 * Keeps something that closes on screen while it plays its way out. Render it while
 * `mounted`; while `closing` it is on its way out: give it the `pop-out` class in place of
 * `pop-in`, and `inert`, so it takes no clicks or focus. Opening again while it leaves brings
 * it straight back.
 */
export function usePresence(open: boolean): { mounted: boolean; closing: boolean } {
  const [lingering, setLingering] = useState(false);
  // It was open in the last render and is not now: it starts to leave with this render.
  const [wasOpen, setWasOpen] = useState(open);
  if (wasOpen !== open) {
    setWasOpen(open);
    setLingering(!open);
  }

  useEffect(() => {
    if (!lingering) {
      return;
    }
    const timer = window.setTimeout(() => setLingering(false), exitDelay());
    return () => window.clearTimeout(timer);
  }, [lingering]);

  const closing = !open && lingering;
  return { mounted: open || closing, closing };
}

/**
 * What `value` last was while there was one. What a menu or dialog shows often goes away the
 * moment it closes (the matches of a search, the message a dialog is about); this keeps it
 * to show while the thing plays its way out.
 */
export function useLastValue<T>(value: T | null | undefined): T | null {
  const last = useRef<T | null>(null);
  if (value !== null && value !== undefined) {
    last.current = value;
  }
  return value ?? last.current;
}
