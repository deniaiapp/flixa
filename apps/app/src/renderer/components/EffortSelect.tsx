import { useEffect, useId, useRef, useState, type Ref } from "react";
import type { ModelOption } from "../../shared/types";
import { sortEfforts } from "../lib/efforts";
import { useMessages } from "../lib/i18n";
import { usePresence } from "../lib/use-presence";
import { modelsMessages } from "../messages/models";
import { ChevronDownIcon } from "./Icons";

/** Message keys of the levels the app has names for. */
const EFFORT_LABELS: Record<string, keyof typeof modelsMessages.en> = {
  none: "effortNone",
  minimal: "effortMinimal",
  low: "effortLow",
  medium: "effortMedium",
  high: "effortHigh",
  xhigh: "effortExtraHigh",
  max: "effortMax",
};

/** The panel's width, its height at its tallest, and the space kept to the window's edges. */
const PANEL_WIDTH = 256;
const PANEL_HEIGHT = 176;
const PANEL_MARGIN = 8;

/** Thumb width in px; the stops sit at the thumb's center. */
const THUMB = 28;

/** Where stop `index` of `count` sits along the track, as a CSS length. */
function stopOffset(index: number, count: number, anchor: "left" | "center"): string {
  const fraction = count > 1 ? index / (count - 1) : 0;
  return `calc(${fraction} * (100% - ${THUMB}px) + ${anchor === "center" ? THUMB / 2 : 0}px)`;
}

/**
 * Reasoning effort as a slider from faster to smarter, one stop per level the model
 * accepts. With no level set, it shows the model's default (`ModelOption.defaultEffort`);
 * the views send that default along, so what is shown is what runs.
 */
export function EffortSelect(props: {
  model: ModelOption | undefined;
  value: string | undefined;
  onChange: (value: string | undefined) => void;
}) {
  const t = useMessages(modelsMessages);
  const [open, setOpen] = useState(false);
  const { mounted, closing } = usePresence(open);
  const [placement, setPlacement] = useState<{ left: number; top?: number; bottom?: number }>({
    left: 0,
  });
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const sliderRef = useRef<HTMLInputElement>(null);
  const titleId = useId();

  useEffect(() => {
    if (!open) {
      return;
    }
    sliderRef.current?.focus({ preventScroll: true });
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    // The panel is placed for where the button was when it opened.
    const close = () => setOpen(false);
    document.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("resize", close);
    document.addEventListener("scroll", close, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("resize", close);
      document.removeEventListener("scroll", close, true);
    };
  }, [open]);

  const levels = useEffortLevels(props.model, props.value, props.onChange);
  if (!levels) {
    return null;
  }
  const { label } = levels;

  const toggle = () => {
    const rect = buttonRef.current?.getBoundingClientRect();
    if (rect) {
      // Beside the button, and pushed back inside the window where the room is short.
      const { innerWidth, innerHeight } = window;
      const left = Math.max(
        PANEL_MARGIN,
        Math.min(rect.left, innerWidth - PANEL_WIDTH - PANEL_MARGIN),
      );
      const up = rect.top >= innerHeight - rect.bottom;
      const edge = Math.max(
        PANEL_MARGIN,
        Math.min(
          (up ? innerHeight - rect.top : rect.bottom) + 6,
          innerHeight - PANEL_MARGIN - PANEL_HEIGHT,
        ),
      );
      setPlacement(up ? { left, bottom: edge } : { left, top: edge });
    }
    setOpen((value) => !value);
  };

  return (
    <div ref={rootRef} className="relative inline-flex min-w-0">
      <button
        ref={buttonRef}
        type="button"
        aria-label={t("reasoningEffortLevel", { level: label })}
        aria-haspopup="dialog"
        aria-expanded={open}
        data-tooltip={t("reasoningEffort")}
        onClick={toggle}
        className={`flex h-7 min-w-0 items-center gap-1.5 rounded-md px-2 text-ui-12 hover:bg-hover hover:text-fg ${
          open ? "bg-hover text-fg" : "text-dim"
        }`}
      >
        <span className="truncate">{label}</span>
        <ChevronDownIcon className="h-3 w-3 opacity-70" />
      </button>

      {mounted ? (
        <div
          role="dialog"
          aria-labelledby={titleId}
          inert={closing}
          onKeyDown={(event) => {
            if (event.key === "Escape" || event.key === "Enter") {
              event.preventDefault();
              event.stopPropagation();
              setOpen(false);
              buttonRef.current?.focus();
            }
          }}
          style={{ ...placement, width: PANEL_WIDTH }}
          // Fixed to the window, so it is never cut off by the edge of a small window.
          className={`${closing ? "pop-out" : "pop-in"} shadow-pop fixed z-50 max-w-[calc(100vw-1rem)] rounded-2xl border border-line bg-canvas p-3.5 ${
            placement.bottom === undefined ? "origin-top-left" : "origin-bottom-left"
          }`}
        >
          <div className="flex items-center justify-between">
            <p id={titleId} className="text-ui-14 text-dim">
              {t.rich("effortLevel", {
                level: <span className="font-semibold text-fg">{label}</span>,
              })}
            </p>
            <span
              data-tooltip={t("effortHint")}
              className="flex h-4 w-4 items-center justify-center rounded-full border border-line-strong text-ui-10 leading-none text-faint"
            >
              ?
            </span>
          </div>

          <div className="mt-3 flex justify-between text-ui-12 text-faint">
            <span>{t("faster")}</span>
            <span>{t("smarter")}</span>
          </div>

          <EffortTrack levels={levels} inputRef={sliderRef} className="mt-1.5 h-9" />

          {levels.defaultEffort === undefined ? (
            // The provider names no default: the level is sent only once picked, and can
            // be handed back to the model.
            <div className="mt-2.5 flex items-center justify-between gap-3 text-ui-11.5 leading-snug text-faint">
              <span>{t("effortMayBeRejected")}</span>
              <button
                type="button"
                disabled={props.value === undefined}
                onClick={() => props.onChange(undefined)}
                className="shrink-0 rounded-md border border-line-strong px-2 py-1 text-dim hover:bg-hover hover:text-fg disabled:opacity-40"
              >
                {t("modelDefault")}
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** The levels a model accepts, the one in use, and how to name and pick one. */
export interface EffortLevels {
  efforts: string[];
  /** The model's own default, when the provider names one. */
  defaultEffort: string | undefined;
  /** The level in use: the one set, else the model's default. */
  current: string | undefined;
  /** Position of `current` in `efforts`; -1 while the level in use is unknown. */
  index: number;
  /** The name of the level in use, or "Model default" when it is unknown. */
  label: string;
  nameOf: (effort: string) => string;
  pick: (position: number) => void;
}

/**
 * The reasoning levels of `model`, or null when it has none to choose from. With no level
 * set, the model's default (`ModelOption.defaultEffort`) is the one in use.
 */
export function useEffortLevels(
  model: ModelOption | undefined,
  value: string | undefined,
  onChange: (value: string | undefined) => void,
): EffortLevels | null {
  const t = useMessages(modelsMessages);
  // A provider that names its levels itself (an ACP agent) also gives them in its order.
  const names = model?.effortLabels;
  const efforts = names ? [...new Set(model?.efforts ?? [])] : sortEfforts(model?.efforts ?? []);
  if (efforts.length === 0) {
    return null;
  }
  // A level the app has no name for is shown as the provider wrote it.
  const nameOf = (effort: string) => {
    const key = EFFORT_LABELS[effort];
    return names?.[effort] ?? (key ? t(key) : effort.charAt(0).toUpperCase() + effort.slice(1));
  };
  const defaultEffort = model?.defaultEffort;
  const current = value ?? defaultEffort;
  const index = current === undefined ? -1 : efforts.indexOf(current);
  return {
    efforts,
    defaultEffort,
    current,
    index,
    // No level set and no default known: the provider or model decides, and does not say which.
    label: current ? nameOf(current) : t("modelDefault"),
    nameOf,
    pick: (position) => {
      const effort = efforts[position];
      if (effort !== undefined && effort !== current) {
        onChange(effort);
      }
    },
  };
}

/** The slider itself: one stop per level, filled up to the level in use. */
export function EffortTrack(props: {
  levels: EffortLevels;
  /** Height and spacing, e.g. `h-9`. */
  className: string;
  inputRef?: Ref<HTMLInputElement>;
}) {
  const t = useMessages(modelsMessages);
  const { efforts, index, label, pick } = props.levels;
  return (
    <div
      className={`relative rounded-xl bg-hover has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-accent/70 ${props.className}`}
    >
      <div className="pointer-events-none absolute inset-1">
        {index > 0 ? (
          <div
            className="effort-fill absolute inset-y-0 left-0 rounded-lg"
            style={{ width: stopOffset(index, efforts.length, "center") }}
          />
        ) : null}
        {efforts.map((effort, position) => (
          <span
            key={effort}
            className="absolute top-1/2 h-1 w-1 -translate-x-1/2 -translate-y-1/2 rounded-full bg-fg/35"
            style={{ left: stopOffset(position, efforts.length, "center") }}
          />
        ))}
        {index === -1 ? null : (
          <span
            className="absolute inset-y-0 rounded-lg bg-white shadow-[0_1px_3px_rgb(0_0_0/0.35),0_0_0_0.5px_rgb(0_0_0/0.12)] transition-[left] duration-150 ease-out"
            style={{ left: stopOffset(index, efforts.length, "left"), width: THUMB }}
          />
        )}
      </div>
      <input
        ref={props.inputRef}
        type="range"
        min={0}
        max={efforts.length - 1}
        step={1}
        value={Math.max(0, index)}
        disabled={efforts.length < 2}
        aria-label={t("reasoningEffort")}
        aria-valuetext={label}
        onChange={(event) => pick(Number(event.target.value))}
        // With no level in use the slider rests at 0, so a click there changes nothing.
        onClick={(event) => {
          if (index === -1) pick(Number(event.currentTarget.value));
        }}
        className="absolute inset-0 m-0 h-full w-full opacity-0"
      />
    </div>
  );
}
