import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";

/** How long the pointer rests on something before its tooltip shows. */
const SHOW_DELAY_MS = 450;
/** Moving on to the next thing this soon after a tooltip shows the next one at once. */
const RESHOW_MS = 300;
/** Between the tooltip and what it is about, and between the tooltip and the window's edge. */
const GAP = 6;
const MARGIN = 8;

const SELECTOR = "[data-tooltip]";

function tooltipTarget(node: EventTarget | null): Element | null {
  return node instanceof Element ? node.closest(SELECTOR) : null;
}

interface Tip {
  text: string;
  /** Where the thing it is about is in the window. */
  anchor: DOMRect;
}

/**
 * The app's tooltips, in place of the system's: give an element `data-tooltip="…"` (a line
 * break in the text starts a new line) and this shows it when the pointer rests on the
 * element or the keyboard focuses it. Rendered once, beside the app.
 *
 * A tooltip repeats or adds to what is on screen; it is not an element's only name, so
 * icon-only buttons keep their `aria-label`.
 */
export function TooltipLayer() {
  const id = useId();
  const [tip, setTip] = useState<Tip | null>(null);
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    /** What the pointer or the focus is on, shown or about to be. */
    let target: Element | null = null;
    /** Clicked or typed on since the pointer came to it: it stays quiet until the pointer leaves. */
    let dismissed: Element | null = null;
    /** We gave `target` its `aria-describedby`, and take it back. */
    let described = false;
    let timer: number | undefined;
    let shown = false;
    let hiddenAt = -Infinity;

    const hide = () => {
      window.clearTimeout(timer);
      if (shown) {
        hiddenAt = performance.now();
      }
      if (described) {
        target?.removeAttribute("aria-describedby");
      }
      shown = false;
      described = false;
      target = null;
      setTip(null);
    };

    const show = (element: Element) => {
      const text = element.getAttribute("data-tooltip")?.trim();
      if (!text || !element.isConnected) {
        return;
      }
      shown = true;
      if (!element.hasAttribute("aria-describedby")) {
        element.setAttribute("aria-describedby", id);
        described = true;
      }
      setTip({ text, anchor: element.getBoundingClientRect() });
    };

    const point = (element: Element | null) => {
      if (element !== dismissed) {
        dismissed = null;
      }
      if (element === target) {
        return;
      }
      hide();
      if (!element || element === dismissed) {
        return;
      }
      target = element;
      const delay = performance.now() - hiddenAt < RESHOW_MS ? 0 : SHOW_DELAY_MS;
      timer = window.setTimeout(() => show(element), delay);
    };

    /** Acting on the thing is not asking what it is. */
    const dismiss = () => {
      dismissed = target ?? dismissed;
      hide();
    };

    const onPointerOver = (event: PointerEvent) => {
      if (event.pointerType !== "touch") {
        point(tooltipTarget(event.target));
      }
    };
    const onPointerOut = (event: PointerEvent) => {
      // The pointer left the window.
      if (event.relatedTarget === null) {
        point(null);
      }
    };
    const onFocusIn = (event: FocusEvent) => {
      const element = event.target instanceof Element ? event.target : null;
      // Focus from the keyboard only: a click focuses too, and has the pointer's tooltip.
      if (element?.matches(":focus-visible")) {
        point(tooltipTarget(element));
      }
    };
    const onFocusOut = () => point(null);

    document.addEventListener("pointerover", onPointerOver);
    document.addEventListener("pointerout", onPointerOut);
    document.addEventListener("focusin", onFocusIn);
    document.addEventListener("focusout", onFocusOut);
    document.addEventListener("pointerdown", dismiss, true);
    document.addEventListener("keydown", dismiss, true);
    document.addEventListener("scroll", dismiss, true);
    window.addEventListener("blur", dismiss);
    return () => {
      hide();
      document.removeEventListener("pointerover", onPointerOver);
      document.removeEventListener("pointerout", onPointerOut);
      document.removeEventListener("focusin", onFocusIn);
      document.removeEventListener("focusout", onFocusOut);
      document.removeEventListener("pointerdown", dismiss, true);
      document.removeEventListener("keydown", dismiss, true);
      document.removeEventListener("scroll", dismiss, true);
      window.removeEventListener("blur", dismiss);
    };
  }, [id]);

  // Under the thing and centered on it; above when there is no room, and never off the window.
  useLayoutEffect(() => {
    const element = ref.current;
    if (!tip || !element) {
      setPosition(null);
      return;
    }
    const { width, height } = element.getBoundingClientRect();
    const { anchor } = tip;
    const below = anchor.bottom + GAP;
    const top =
      below + height > window.innerHeight - MARGIN && anchor.top - GAP - height >= MARGIN
        ? anchor.top - GAP - height
        : below;
    const left = Math.max(
      MARGIN,
      Math.min(anchor.left + anchor.width / 2 - width / 2, window.innerWidth - width - MARGIN),
    );
    setPosition({ left, top });
  }, [tip]);

  if (!tip) {
    return null;
  }
  return (
    <div
      ref={ref}
      id={id}
      role="tooltip"
      // Measured first, then shown where it fits.
      style={position ?? { left: 0, top: 0, visibility: "hidden" }}
      className={`${position ? "fade-in" : ""} shadow-pop pointer-events-none fixed z-[100] max-w-80 rounded-md border border-line bg-raised px-2 py-1 text-[12px] leading-snug break-words whitespace-pre-line text-fg`}
    >
      {tip.text}
    </div>
  );
}
