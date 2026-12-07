import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { isFontName, MAX_FONTS } from "../../shared/types";
import { defaultFontName, fontStack, useInstalledFonts, type FontKind } from "../lib/fonts";
import { useMessages } from "../lib/i18n";
import { menuPlacement } from "../lib/scroll-parent";
import { isTouchScreen } from "../lib/platform";
import { usePresence } from "../lib/use-presence";
import { settingsMessages } from "../messages/settings";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  ChevronDownIcon,
  PlusIcon,
  SearchIcon,
  SpinnerIcon,
  XIcon,
} from "./Icons";

/** How tall the menu gets where there is room. */
const MAX_MENU_HEIGHT = 420;
/** Installed fonts shown at once; typing narrows the rest down. */
const MAX_LISTED = 300;

interface FontOption {
  name: string;
  /** Typed, not among the fonts found: added as it is written. */
  typed: boolean;
}

/**
 * A font setting: the fonts in use, first choice first, and a list of the fonts installed to
 * add from, each name shown in its own font. A name can also be typed (a font the list does
 * not have, or a remote device's browser, which cannot list them). None in use: the default.
 */
export function FontPicker(props: {
  label: string;
  kind: FontKind;
  value: readonly string[];
  onChange: (fonts: string[]) => void;
}) {
  const { value, kind } = props;
  const t = useMessages(settingsMessages);
  const { fonts, loading, load } = useInstalledFonts();
  const [open, setOpen] = useState(false);
  const { mounted, closing } = usePresence(open);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [placement, setPlacement] = useState({ up: false, maxHeight: MAX_MENU_HEIGHT });
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const listId = useId();

  const full = value.length >= MAX_FONTS;
  const typed = query.trim();
  const needle = typed.toLowerCase();
  const matches = fonts.filter(
    (font) => !value.includes(font) && (!needle || font.toLowerCase().includes(needle)),
  );
  const options: FontOption[] = [
    ...(typed &&
    isFontName(typed) &&
    !value.some((font) => font.toLowerCase() === needle) &&
    !fonts.some((font) => font.toLowerCase() === needle)
      ? [{ name: typed, typed: true }]
      : []),
    ...matches.slice(0, MAX_LISTED).map((name) => ({ name, typed: false })),
  ];

  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) {
      buttonRef.current?.focus();
    }
  };

  const openMenu = () => {
    // On the click, which the browser asks for before it lists the fonts.
    load();
    setPlacement(menuPlacement(rootRef.current, MAX_MENU_HEIGHT));
    setQuery("");
    setActive(0);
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
    const onResize = () => setPlacement(menuPlacement(rootRef.current, MAX_MENU_HEIGHT));
    document.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("resize", onResize);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("resize", onResize);
    };
  }, [open]);

  useEffect(() => {
    // Not on a touch screen, where the keyboard would cover the list.
    if (open && !isTouchScreen()) {
      searchRef.current?.focus({ preventScroll: true });
    }
  }, [open]);

  useEffect(() => {
    if (open) {
      listRef.current
        ?.querySelector<HTMLElement>('[data-active="true"]')
        ?.scrollIntoView({ block: "nearest" });
    }
  }, [open, active, needle]);

  const add = (option: FontOption | undefined) => {
    if (!option || full) {
      return;
    }
    props.onChange([...value, option.name]);
    setQuery("");
    setActive(0);
    if (!isTouchScreen()) {
      searchRef.current?.focus();
    }
  };

  const move = (index: number, step: -1 | 1) => {
    const next = [...value];
    const other = index + step;
    if (other < 0 || other >= next.length) {
      return;
    }
    [next[index], next[other]] = [next[other]!, next[index]!];
    props.onChange(next);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing) {
      return;
    }
    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        setActive((index) => Math.min(options.length - 1, index + 1));
        break;
      case "ArrowUp":
        event.preventDefault();
        setActive((index) => Math.max(0, index - 1));
        break;
      case "Enter":
        if (event.target === searchRef.current) {
          event.preventDefault();
          add(options[active]);
        }
        break;
      case "Escape":
        event.preventDefault();
        event.stopPropagation();
        close(true);
        break;
    }
  };

  const iconButton =
    "flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-faint hover:bg-hover hover:text-fg disabled:opacity-30 disabled:hover:bg-transparent";

  return (
    <div ref={rootRef} className="relative">
      <button
        ref={buttonRef}
        type="button"
        aria-label={props.label}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => (open ? close(false) : openMenu())}
        className={`flex h-8 w-56 items-center gap-2 rounded-lg border bg-canvas px-3 text-left text-ui-13 hover:border-line-strong ${
          open ? "border-line-strong" : "border-line"
        }`}
      >
        <span
          className={`min-w-0 flex-1 truncate ${value.length ? "" : "text-dim"}`}
          style={{ fontFamily: fontStack(value, kind) }}
        >
          {value.length
            ? value.join(", ")
            : t("fontDefault", { name: defaultFontName(kind, t.locale) })}
        </span>
        <ChevronDownIcon className="h-3 w-3 shrink-0 text-dim" />
      </button>

      {mounted ? (
        <div
          role="dialog"
          aria-label={props.label}
          onKeyDown={onKeyDown}
          inert={closing}
          style={{ maxHeight: placement.maxHeight }}
          className={`${closing ? "pop-out" : "pop-in"} shadow-pop absolute right-0 z-50 flex w-72 flex-col overflow-hidden rounded-xl border border-line bg-canvas ${
            placement.up
              ? "bottom-full mb-1.5 origin-bottom-right"
              : "top-full mt-1.5 origin-top-right"
          }`}
        >
          {value.length > 0 ? (
            <div className="max-h-40 shrink-0 overflow-y-auto overscroll-contain border-b border-line p-1">
              <div className="px-2.5 pt-1.5 pb-1 text-ui-11 font-medium text-faint">
                {t("fontInUse")}
              </div>
              {value.map((font, index) => (
                <div
                  key={font}
                  className="group flex h-8 items-center gap-1 rounded-lg pr-1 pl-2.5 hover:bg-hover/60"
                >
                  <span className="w-4 shrink-0 text-ui-11 text-faint tabular-nums">
                    {index + 1}
                  </span>
                  <span
                    className="min-w-0 flex-1 truncate text-ui-13"
                    style={{ fontFamily: fontStack([font], kind) }}
                  >
                    {font}
                  </span>
                  <button
                    type="button"
                    aria-label={t("fontMoveUp", { name: font })}
                    disabled={index === 0}
                    onClick={() => move(index, -1)}
                    className={iconButton}
                  >
                    <ArrowUpIcon className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    aria-label={t("fontMoveDown", { name: font })}
                    disabled={index === value.length - 1}
                    onClick={() => move(index, 1)}
                    className={iconButton}
                  >
                    <ArrowDownIcon className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    aria-label={t("fontRemove", { name: font })}
                    onClick={() => props.onChange(value.filter((other) => other !== font))}
                    className={iconButton}
                  >
                    <XIcon className="h-3 w-3" />
                  </button>
                </div>
              ))}
            </div>
          ) : null}

          <div className="flex shrink-0 items-center gap-2 border-b border-line px-3 text-dim">
            <SearchIcon className="h-3.5 w-3.5" />
            <input
              ref={searchRef}
              value={query}
              disabled={full}
              spellCheck={false}
              role="combobox"
              aria-expanded
              aria-controls={listId}
              aria-activedescendant={options[active] ? `${listId}-${active}` : undefined}
              aria-label={t("fontSearch")}
              placeholder={full ? t("fontMax", { count: MAX_FONTS }) : t("fontSearch")}
              onChange={(event) => {
                setQuery(event.target.value);
                setActive(0);
              }}
              className="h-9 min-w-0 flex-1 bg-transparent text-ui-13 text-fg placeholder:text-faint disabled:cursor-not-allowed"
            />
          </div>

          <div
            ref={listRef}
            id={listId}
            role="listbox"
            aria-label={props.label}
            className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1"
          >
            {full ? null : loading && fonts.length === 0 ? (
              <p className="flex items-center gap-2 px-2.5 py-2 text-ui-12 text-faint">
                <SpinnerIcon className="h-3.5 w-3.5" />
                {t("fontLoading")}
              </p>
            ) : options.length === 0 ? (
              <p className="px-2.5 py-2 text-ui-12 text-faint">
                {fonts.length === 0 ? t("fontNoList") : t("fontNoMatches")}
              </p>
            ) : (
              options.map((option, index) => (
                <div
                  key={`${option.typed ? "typed" : "font"}:${option.name}`}
                  id={`${listId}-${index}`}
                  role="option"
                  aria-selected={index === active}
                  data-active={index === active}
                  onPointerMove={() => setActive(index)}
                  onClick={() => add(option)}
                  className={`flex h-8 cursor-default items-center gap-2 rounded-lg px-2.5 text-ui-13 ${
                    index === active ? "bg-hover" : ""
                  }`}
                >
                  <span
                    className="min-w-0 flex-1 truncate"
                    style={{ fontFamily: fontStack([option.name], kind) }}
                  >
                    {option.typed ? t("fontUse", { name: option.name }) : option.name}
                  </span>
                  {index === active ? <PlusIcon className="h-3 w-3 shrink-0 text-dim" /> : null}
                </div>
              ))
            )}
          </div>

          {value.length > 0 ? (
            <div className="shrink-0 border-t border-line p-1">
              <button
                type="button"
                onClick={() => {
                  props.onChange([]);
                  searchRef.current?.focus();
                }}
                className="flex h-8 w-full items-center rounded-lg px-2.5 text-left text-ui-12.5 text-dim hover:bg-hover hover:text-fg"
              >
                {t("fontUseDefault", { name: defaultFontName(kind, t.locale) })}
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
