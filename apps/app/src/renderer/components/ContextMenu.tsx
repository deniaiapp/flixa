import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from "react";
import { useLastValue, usePresence } from "../lib/use-presence";

export interface ContextMenuItem {
  label: string;
  onSelect: () => void;
  disabled?: boolean;
  /** Something that cannot be undone; shown in red. */
  danger?: boolean;
  /** Draws a line above this item, to set a group apart. */
  separated?: boolean;
}

type OpenMenu = (event: MouseEvent, items: ContextMenuItem[]) => void;

const ContextMenuContext = createContext<OpenMenu>(() => undefined);

/**
 * Opens the app's context menu at the pointer: `onContextMenu={(event) => open(event, items)}`.
 * An empty list opens nothing and leaves the event alone.
 */
export function useContextMenu(): OpenMenu {
  return useContext(ContextMenuContext);
}

/** Space kept between the menu and the window's edges. */
const MARGIN = 8;

interface MenuState {
  x: number;
  y: number;
  items: ContextMenuItem[];
  /** What had the focus, to give it back when the menu closes. */
  opener: Element | null;
}

/** Holds the one context menu of the window; everything inside can open it. */
export function ContextMenuProvider({ children }: { children: ReactNode }) {
  const [menu, setMenu] = useState<MenuState | null>(null);
  const { mounted, closing } = usePresence(menu !== null);
  const shown = useLastValue(menu);
  const [active, setActive] = useState(-1);
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  const open = useCallback<OpenMenu>((event, items) => {
    if (items.length === 0) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    setActive(-1);
    setPosition(null);
    setMenu({ x: event.clientX, y: event.clientY, items, opener: document.activeElement });
  }, []);

  const close = useCallback((refocus: boolean) => {
    setMenu((current) => {
      if (refocus && current?.opener instanceof HTMLElement && current.opener.isConnected) {
        current.opener.focus();
      }
      return null;
    });
  }, []);

  // Placed once its size is known: at the pointer, moved in from the window's edges.
  useLayoutEffect(() => {
    const element = ref.current;
    if (!menu || !element) {
      return;
    }
    const { width, height } = element.getBoundingClientRect();
    setPosition({
      left: Math.max(MARGIN, Math.min(menu.x, window.innerWidth - width - MARGIN)),
      top: Math.max(MARGIN, Math.min(menu.y, window.innerHeight - height - MARGIN)),
    });
  }, [menu]);

  // The keys go to the menu once it is placed: it cannot take the focus while hidden.
  useLayoutEffect(() => {
    if (menu && position) {
      ref.current?.focus({ preventScroll: true });
    }
  }, [menu, position]);

  useEffect(() => {
    if (!menu) {
      return;
    }
    const dismiss = () => close(false);
    const onPointerDown = (event: PointerEvent) => {
      if (!ref.current?.contains(event.target as Node)) {
        dismiss();
      }
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("scroll", dismiss, true);
    window.addEventListener("resize", dismiss);
    window.addEventListener("blur", dismiss);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("scroll", dismiss, true);
      window.removeEventListener("resize", dismiss);
      window.removeEventListener("blur", dismiss);
    };
  }, [menu, close]);

  const items = shown?.items ?? [];
  const choose = (item: ContextMenuItem | undefined) => {
    if (!item || item.disabled) {
      return;
    }
    close(true);
    item.onSelect();
  };
  /** The next item that can be chosen from `from`, going `step` and wrapping around. */
  const step = (from: number, direction: 1 | -1): number => {
    for (let moved = 1; moved <= items.length; moved += 1) {
      const index = (from + direction * moved + items.length * 2) % items.length;
      if (!items[index]?.disabled) {
        return index;
      }
    }
    return -1;
  };

  return (
    <ContextMenuContext value={open}>
      {children}
      {mounted && shown ? (
        <div
          ref={ref}
          role="menu"
          tabIndex={-1}
          inert={closing}
          // A right-click on the menu itself is not another menu.
          onContextMenu={(event) => event.preventDefault()}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              close(true);
            } else if (event.key === "ArrowDown") {
              event.preventDefault();
              setActive((index) => step(index, 1));
            } else if (event.key === "ArrowUp") {
              event.preventDefault();
              setActive((index) => step(index === -1 ? 0 : index, -1));
            } else if (event.key === "Home") {
              event.preventDefault();
              setActive(step(-1, 1));
            } else if (event.key === "End") {
              event.preventDefault();
              setActive(step(0, -1));
            } else if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              choose(items[active]);
            } else if (event.key === "Tab") {
              event.preventDefault();
              close(true);
            }
          }}
          style={{
            left: position?.left ?? shown.x,
            top: position?.top ?? shown.y,
            // Not shown until it is placed, so it never jumps in from an edge.
            visibility: position || closing ? "visible" : "hidden",
          }}
          className={`${closing ? "pop-out" : "pop-in"} no-drag shadow-pop fixed z-[60] flex min-w-44 origin-top-left flex-col rounded-xl border border-line bg-canvas p-1 text-[13px] outline-none`}
        >
          {items.map((item, index) => (
            <div key={`${index}:${item.label}`} className="flex flex-col">
              {item.separated ? <div className="mx-1 my-1 border-t border-line" /> : null}
              <button
                type="button"
                role="menuitem"
                tabIndex={-1}
                disabled={item.disabled}
                onPointerMove={() => {
                  if (!item.disabled) setActive(index);
                }}
                onPointerLeave={() => setActive(-1)}
                onClick={() => choose(item)}
                className={`flex h-8 items-center rounded-lg px-2.5 text-left disabled:opacity-40 ${
                  index === active ? "bg-hover" : ""
                } ${item.danger ? "text-red-600 dark:text-red-400" : ""}`}
              >
                {item.label}
              </button>
            </div>
          ))}
        </div>
      ) : null}
    </ContextMenuContext>
  );
}
