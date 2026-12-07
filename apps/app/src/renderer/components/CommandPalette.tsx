import { useEffect, useRef, useState } from "react";
import { useMessages } from "../lib/i18n";
import { dialogMessages } from "../messages/dialogs";
import { SearchIcon } from "./Icons";

export interface PaletteItem {
  id: string;
  label: string;
  /** Heading the item is listed under. */
  group: string;
  /** Dim text at the right edge: a shortcut, or the thread's project. */
  hint?: string;
  /** Extra words the search matches. */
  keywords?: string;
  run: () => void;
}

/** Items whose label, hint, or keywords contain every word of the query. */
export function filterPaletteItems(items: PaletteItem[], query: string): PaletteItem[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) {
    return items;
  }
  return items.filter((item) => {
    const haystack = `${item.label} ${item.hint ?? ""} ${item.keywords ?? ""}`.toLowerCase();
    return words.every((word) => haystack.includes(word));
  });
}

/** Search box over actions and threads; opened with Ctrl/Cmd+K. */
export function CommandPalette({
  items,
  closing = false,
  onClose,
}: {
  items: PaletteItem[];
  /** It is playing its way out: shown, but taking no input. */
  closing?: boolean;
  onClose: () => void;
}) {
  const t = useMessages(dialogMessages);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const filtered = filterPaletteItems(items, query);

  useEffect(() => {
    listRef.current
      ?.querySelector<HTMLElement>('[data-active="true"]')
      ?.scrollIntoView({ block: "nearest" });
  }, [active, query]);

  const choose = (item: PaletteItem | undefined) => {
    if (item) {
      onClose();
      item.run();
    }
  };

  return (
    <div
      inert={closing}
      className={`${closing ? "fade-out" : "fade-in"} absolute inset-0 z-50 flex justify-center bg-black/25 px-6 pt-[14vh]`}
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-label={t("commandPalette")}
        className={`${closing ? "pop-out" : "pop-in"} shadow-pop flex max-h-[60vh] w-full max-w-xl flex-col self-start overflow-hidden rounded-2xl border border-line bg-canvas`}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) {
            return;
          }
          if (event.key === "ArrowDown") {
            event.preventDefault();
            setActive((index) => Math.min(filtered.length - 1, index + 1));
          } else if (event.key === "ArrowUp") {
            event.preventDefault();
            setActive((index) => Math.max(0, index - 1));
          } else if (event.key === "Enter") {
            event.preventDefault();
            choose(filtered[active]);
          } else if (event.key === "Escape") {
            event.preventDefault();
            onClose();
          }
        }}
      >
        <div className="flex shrink-0 items-center gap-2.5 border-b border-line px-4 text-dim">
          <SearchIcon className="h-4 w-4" />
          <input
            autoFocus
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setActive(0);
            }}
            placeholder={t("searchPlaceholder")}
            aria-label={t("searchLabel")}
            className="h-12 min-w-0 flex-1 bg-transparent text-ui-14 text-fg placeholder:text-faint"
          />
        </div>
        <div
          ref={listRef}
          role="listbox"
          className="scroll-stable min-h-0 flex-1 overflow-y-auto py-1.5 pl-1.5"
        >
          {filtered.length === 0 ? (
            <p className="px-3 py-3 text-ui-13 text-faint">{t("noMatches")}</p>
          ) : null}
          {filtered.map((item, index) => (
            <div key={item.id}>
              {item.group !== filtered[index - 1]?.group ? (
                <div className="px-2.5 pt-2 pb-1 text-ui-11 font-medium text-faint">
                  {item.group}
                </div>
              ) : null}
              <div
                role="option"
                aria-selected={index === active}
                data-active={index === active}
                onPointerMove={() => setActive(index)}
                onClick={() => choose(item)}
                className={`flex h-9 items-center gap-3 rounded-lg px-2.5 text-ui-13 ${
                  index === active ? "bg-hover" : ""
                }`}
              >
                <span className="min-w-0 flex-1 truncate">{item.label}</span>
                {item.hint ? (
                  <span className="max-w-[40%] shrink-0 truncate text-ui-11.5 text-faint">
                    {item.hint}
                  </span>
                ) : null}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
