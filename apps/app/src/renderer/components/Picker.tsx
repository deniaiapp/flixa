import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { useMessages } from "../lib/i18n";
import { scrollParent } from "../lib/scroll-parent";
import { isTouchScreen } from "../lib/platform";
import { usePresence } from "../lib/use-presence";
import { modelsMessages } from "../messages/models";
import { CheckIcon, ChevronDownIcon, SearchIcon } from "./Icons";

export interface PickerOption<T extends string> {
  value: T;
  label: string;
  /** Second line under the label. */
  description?: string;
  /** Heading shown above the first option of each group. */
  group?: string;
  /**
   * Longer text and facts (e.g. the context window) for the panel under the list, which
   * shows them for the highlighted option. Rows stay one line tall.
   */
  hint?: string;
  meta?: string;
  /** Short tag at the right edge, e.g. `Tier 3 · 4x`. */
  badge?: string;
  /** Shown but not selectable, e.g. a model the plan does not include. */
  disabled?: boolean;
}

interface PickerProps<T extends string> {
  /** Accessible name, e.g. `Model`. */
  label: string;
  value: T;
  options: PickerOption<T>[];
  onChange: (value: T) => void;
  disabled?: boolean;
  icon?: ReactNode;
  /** Button text; defaults to the selected option's label. */
  display?: string;
  /** Shown after the button text, e.g. the selected model's usage multiplier. */
  trailing?: ReactNode;
}

/** Lists longer than this get a search box. */
const SEARCH_THRESHOLD = 8;
const MAX_MENU_HEIGHT = 340;

/** A compact menu button: the app's replacement for a native `<select>`. */
export function Picker<T extends string>(props: PickerProps<T>) {
  const { options, value } = props;
  const t = useMessages(modelsMessages);
  // English writes the name in lower case inside the sentence; Japanese keeps it as it is.
  const searchLabel = t.locale === "en" ? props.label.toLowerCase() : props.label;
  const [open, setOpen] = useState(false);
  const { mounted, closing } = usePresence(open);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [placement, setPlacement] = useState({ up: true, maxHeight: MAX_MENU_HEIGHT });
  // Opens to the right of the button's left edge, or, where that would cross the right edge
  // of the page or window (a button at the end of a settings row), to the left of its right.
  const [alignRight, setAlignRight] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const listId = useId();

  const searchable = options.length > SEARCH_THRESHOLD;
  const needle = query.trim().toLowerCase();
  const filtered = needle
    ? options.filter(
        (option) =>
          option.label.toLowerCase().includes(needle) ||
          option.value.toLowerCase().includes(needle),
      )
    : options;
  const selected = options.find((option) => option.value === value);
  const hasDetails = options.some((option) => option.hint || option.meta);

  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) {
      buttonRef.current?.focus();
    }
  };

  const openMenu = () => {
    const rect = buttonRef.current?.getBoundingClientRect();
    if (rect) {
      // Inside the page that scrolls around the button, which cuts off what is drawn past it.
      const page = scrollParent(rootRef.current);
      const above = rect.top - Math.max(0, page?.top ?? 0);
      const below = Math.min(window.innerHeight, page?.bottom ?? window.innerHeight) - rect.bottom;
      const up = above >= below;
      setPlacement({
        up,
        maxHeight: Math.max(140, Math.min(MAX_MENU_HEIGHT, (up ? above : below) - 20)),
      });
    }
    setAlignRight(false);
    setQuery("");
    setActive(
      Math.max(
        0,
        options.findIndex((option) => option.value === value),
      ),
    );
    setOpen(true);
  };

  useEffect(() => {
    if (!open) {
      return;
    }
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  // The menu's width is known once it is drawn: before it shows, flip it if it does not fit.
  useLayoutEffect(() => {
    const root = rootRef.current;
    const menu = menuRef.current;
    if (!open || !root || !menu) {
      return;
    }
    const page = scrollParent(root);
    const right = Math.min(window.innerWidth, page?.right ?? window.innerWidth) - 8;
    // `offsetWidth`: the width without the opening animation's scale.
    setAlignRight(root.getBoundingClientRect().left + menu.offsetWidth > right);
  }, [open]);

  useEffect(() => {
    if (open) {
      const target = menuRef.current?.querySelector<HTMLElement>("[data-focus]");
      // A search box only where typing is at hand: on a touch screen the keyboard would cover
      // the list. The list itself takes the focus there.
      const focus =
        target instanceof HTMLInputElement && isTouchScreen()
          ? menuRef.current?.querySelector<HTMLElement>('[role="listbox"]')
          : target;
      focus?.focus({ preventScroll: true });
    }
  }, [open]);

  useEffect(() => {
    if (open) {
      menuRef.current
        ?.querySelector<HTMLElement>('[data-active="true"]')
        ?.scrollIntoView({ block: "nearest" });
    }
  }, [open, active, needle]);

  const choose = (option: PickerOption<T> | undefined) => {
    if (!option || option.disabled) {
      return;
    }
    close(true);
    if (option.value !== value) {
      props.onChange(option.value);
    }
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing) {
      return;
    }
    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        setActive((index) => Math.min(filtered.length - 1, index + 1));
        break;
      case "ArrowUp":
        event.preventDefault();
        setActive((index) => Math.max(0, index - 1));
        break;
      case "Home":
        event.preventDefault();
        setActive(0);
        break;
      case "End":
        event.preventDefault();
        setActive(filtered.length - 1);
        break;
      case "Enter":
        event.preventDefault();
        choose(filtered[active]);
        break;
      case "Escape":
        event.preventDefault();
        event.stopPropagation();
        close(true);
        break;
      case "Tab":
        close(false);
        break;
    }
  };

  return (
    <div ref={rootRef} className="relative inline-flex min-w-0">
      <button
        ref={buttonRef}
        type="button"
        aria-label={props.label}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        data-tooltip={props.label}
        disabled={props.disabled}
        onClick={() => (open ? close(false) : openMenu())}
        className={`flex h-7 min-w-0 items-center gap-1.5 rounded-md px-2 text-ui-12 hover:bg-hover hover:text-fg disabled:opacity-50 ${
          open ? "bg-hover text-fg" : "text-dim"
        }`}
      >
        {props.icon}
        {/* Baseline-aligned, so a smaller trailing chip sits on the label's text line. */}
        <span className="flex min-w-0 items-baseline gap-1.5">
          <span className="max-w-48 truncate">{props.display ?? selected?.label ?? value}</span>
          {props.trailing}
        </span>
        <ChevronDownIcon className="h-3 w-3 opacity-70" />
      </button>

      {mounted ? (
        <div
          ref={menuRef}
          onKeyDown={onKeyDown}
          inert={closing}
          style={{ maxHeight: placement.maxHeight }}
          className={`${closing ? "pop-out" : "pop-in"} shadow-pop absolute z-50 flex flex-col overflow-hidden rounded-xl border border-line bg-canvas ${hasDetails ? "w-80" : "w-max max-w-96 min-w-56"} ${
            placement.up ? "bottom-full mb-1.5" : "top-full mt-1.5"
          } ${
            alignRight
              ? `right-0 ${placement.up ? "origin-bottom-right" : "origin-top-right"}`
              : `left-0 ${placement.up ? "origin-bottom-left" : "origin-top-left"}`
          }`}
        >
          {searchable ? (
            <div className="flex shrink-0 items-center gap-2 border-b border-line px-3 text-dim">
              <SearchIcon className="h-3.5 w-3.5" />
              <input
                data-focus
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setActive(0);
                }}
                placeholder={t("searchPlaceholder", { label: searchLabel })}
                aria-label={t("search", { label: searchLabel })}
                className="h-9 min-w-0 flex-1 bg-transparent text-ui-13 text-fg placeholder:text-faint"
              />
            </div>
          ) : null}
          <div
            id={listId}
            role="listbox"
            aria-label={props.label}
            tabIndex={-1}
            {...(searchable ? {} : { "data-focus": true })}
            className="min-h-0 flex-1 overflow-y-auto p-1 outline-none"
          >
            {filtered.length === 0 ? (
              <p className="px-2.5 py-2 text-ui-12 text-faint">{t("noMatches")}</p>
            ) : null}
            {filtered.map((option, index) => {
              const isSelected = option.value === value;
              const heading =
                option.group && option.group !== filtered[index - 1]?.group ? option.group : null;
              return (
                <div key={option.value}>
                  {heading ? (
                    <div className="px-2.5 pt-2 pb-1 text-ui-11 font-medium text-faint">
                      {heading}
                    </div>
                  ) : null}
                  <div
                    role="option"
                    aria-selected={isSelected}
                    aria-disabled={option.disabled || undefined}
                    data-active={index === active}
                    onPointerMove={() => setActive(index)}
                    onClick={() => choose(option)}
                    className={`flex items-center gap-3 rounded-lg px-2.5 py-1.5 text-ui-13 ${
                      index === active ? "bg-hover" : ""
                    } ${option.disabled ? "opacity-50" : ""}`}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">{option.label}</span>
                      {option.description ? (
                        <span className="block text-ui-11.5 leading-snug text-dim">
                          {option.description}
                        </span>
                      ) : null}
                    </span>
                    {option.badge ? (
                      <span className="mt-px shrink-0 self-start rounded-md border border-line-strong px-1.5 py-px text-ui-10.5 font-medium text-dim tabular-nums">
                        {option.badge}
                      </span>
                    ) : null}
                    {/* Every row keeps the check's slot, so badges line up and nothing shifts. */}
                    <span className="mt-[3px] flex h-3.5 w-3.5 shrink-0 items-center justify-center self-start">
                      {isSelected ? <CheckIcon className="h-3.5 w-3.5 text-accent" /> : null}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
          {hasDetails ? (
            // Fixed height, and the menu has a fixed width: no text length resizes the menu.
            <div
              aria-live="polite"
              className="h-[4.25rem] shrink-0 border-t border-line px-3.5 py-2 text-ui-11.5 leading-snug"
            >
              <p className="line-clamp-2 text-dim">{filtered[active]?.hint}</p>
              <p className="mt-0.5 truncate text-faint">{filtered[active]?.meta}</p>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
