/** The box of the nearest ancestor that scrolls, which clips what is drawn past it. */
export function scrollParent(element: HTMLElement | null): DOMRect | null {
  for (let node = element?.parentElement; node; node = node.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(node).overflowY)) {
      return node.getBoundingClientRect();
    }
  }
  return null;
}

/**
 * Where a menu under or over an element fits: below it while there is room for `wanted`
 * pixels, else on the side with more room, and how tall it may get there, kept inside the
 * page that scrolls around it and the window.
 */
export function menuPlacement(
  anchor: HTMLElement | null,
  wanted: number,
): { up: boolean; maxHeight: number } {
  const box = anchor?.getBoundingClientRect();
  if (!box) {
    return { up: false, maxHeight: wanted };
  }
  const page = scrollParent(anchor);
  const top = Math.max(0, page?.top ?? 0);
  const bottom = Math.min(window.innerHeight, page?.bottom ?? window.innerHeight);
  // The menu's 6px gap from the element, and 12px from the page's edge.
  const below = bottom - box.bottom - 18;
  const above = box.top - top - 18;
  const up = below < wanted && above > below;
  return { up, maxHeight: Math.max(96, Math.min(wanted, up ? above : below)) };
}
