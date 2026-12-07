import { useRef, useState } from "react";
import { useMessages } from "../lib/i18n";
import { chromeMessages } from "../messages/chrome";

/** How much of the two panes' width the side pane may take, in percent. */
export const MIN_SPLIT_SHARE = 25;
export const MAX_SPLIT_SHARE = 75;
export const DEFAULT_SPLIT_SHARE = 50;

/** What an arrow key moves the border by, in percent. */
const KEY_STEP = 2;

export function clampSplitShare(share: number): number {
  return Number.isFinite(share)
    ? Math.min(MAX_SPLIT_SHARE, Math.max(MIN_SPLIT_SHARE, share))
    : DEFAULT_SPLIT_SHARE;
}

/**
 * The side pane's share when the border between the panes is at `pointerX`: the panes fill
 * the stretch from `left` that is `width` wide, the side pane at its right end.
 */
export function splitShareAt(pointerX: number, left: number, width: number): number {
  return width > 0
    ? clampSplitShare(((left + width - pointerX) / width) * 100)
    : DEFAULT_SPLIT_SHARE;
}

/**
 * The border between the main pane and the one to its side: drag it to change their
 * widths, or focus it and use the arrow keys; a double-click makes them equal again. It is
 * rendered between the two panes, and measures against its parent.
 */
export function SplitHandle({
  share,
  onChange,
}: {
  /** The side pane's share of the two panes' width, in percent. */
  share: number;
  onChange: (share: number) => void;
}) {
  const t = useMessages(chromeMessages);
  const ref = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);

  const shareAt = (pointerX: number): number | null => {
    const bounds = ref.current?.parentElement?.getBoundingClientRect();
    return bounds ? splitShareAt(pointerX, bounds.left, bounds.width) : null;
  };

  return (
    <div
      ref={ref}
      role="separator"
      aria-orientation="vertical"
      aria-label={t("splitWidth")}
      aria-valuemin={MIN_SPLIT_SHARE}
      aria-valuemax={MAX_SPLIT_SHARE}
      aria-valuenow={Math.round(share)}
      tabIndex={0}
      data-tooltip={dragging ? undefined : t("splitHint")}
      onPointerDown={(event) => {
        if (event.button !== 0) {
          return;
        }
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        setDragging(true);
      }}
      onPointerMove={(event) => {
        if (!dragging) {
          return;
        }
        const next = shareAt(event.clientX);
        if (next !== null) {
          onChange(next);
        }
      }}
      onPointerUp={() => setDragging(false)}
      onPointerCancel={() => setDragging(false)}
      onLostPointerCapture={() => setDragging(false)}
      onDoubleClick={() => onChange(DEFAULT_SPLIT_SHARE)}
      onKeyDown={(event) => {
        // The border moves the way the arrow points; the side pane is on its right.
        const step =
          event.key === "ArrowLeft" ? KEY_STEP : event.key === "ArrowRight" ? -KEY_STEP : 0;
        if (step !== 0) {
          event.preventDefault();
          onChange(clampSplitShare(share + step));
        } else if (event.key === "Home" || event.key === "End") {
          event.preventDefault();
          onChange(event.key === "Home" ? MAX_SPLIT_SHARE : MIN_SPLIT_SHARE);
        }
      }}
      // Wider than the line it shows, so it is easy to take hold of; over the title bars it
      // must not drag the window.
      className={`no-drag group/split relative z-10 w-px shrink-0 cursor-col-resize touch-none bg-line outline-none before:absolute before:inset-y-0 before:-left-1 before:w-2 before:content-[''] after:absolute after:inset-y-0 after:-left-px after:w-[3px] after:bg-accent after:opacity-0 after:transition-opacity hover:after:opacity-60 focus-visible:after:opacity-100 ${
        dragging ? "after:opacity-100" : ""
      }`}
    />
  );
}
