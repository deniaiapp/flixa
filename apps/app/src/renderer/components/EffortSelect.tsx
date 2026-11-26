import { useEffect, useId, useRef, useState } from "react";
import type { ModelOption } from "../../shared/types";
import { sortEfforts } from "../lib/efforts";
import { ChevronDownIcon } from "./Icons";

const EFFORT_LABELS: Record<string, string> = {
  none: "None",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra high",
  max: "Max",
};

function effortLabel(effort: string): string {
  return EFFORT_LABELS[effort] ?? effort.charAt(0).toUpperCase() + effort.slice(1);
}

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
  const [open, setOpen] = useState(false);
  const [up, setUp] = useState(true);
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
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  const efforts = sortEfforts(props.model?.efforts ?? []);
  if (efforts.length === 0) {
    return null;
  }
  const defaultEffort = props.model?.defaultEffort;
  const current = props.value ?? defaultEffort;
  // -1 while the level in use is unknown (no setting, and the provider names no default).
  const index = current === undefined ? -1 : efforts.indexOf(current);
  // No level set and no default known: the provider or model decides, and does not say which.
  const label = current ? effortLabel(current) : "Model default";

  const pick = (position: number) => {
    const effort = efforts[position];
    if (effort !== undefined && effort !== current) {
      props.onChange(effort);
    }
  };

  const toggle = () => {
    const rect = buttonRef.current?.getBoundingClientRect();
    if (rect) {
      setUp(rect.top >= window.innerHeight - rect.bottom);
    }
    setOpen((value) => !value);
  };

  return (
    <div ref={rootRef} className="relative inline-flex min-w-0">
      <button
        ref={buttonRef}
        type="button"
        aria-label={`Reasoning effort: ${label}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        title="Reasoning effort"
        onClick={toggle}
        className={`flex h-7 min-w-0 items-center gap-1.5 rounded-md px-2 text-[12px] hover:bg-hover hover:text-fg ${
          open ? "bg-hover text-fg" : "text-dim"
        }`}
      >
        <span className="truncate">{label}</span>
        <ChevronDownIcon className="h-3 w-3 opacity-70" />
      </button>

      {open ? (
        <div
          role="dialog"
          aria-labelledby={titleId}
          onKeyDown={(event) => {
            if (event.key === "Escape" || event.key === "Enter") {
              event.preventDefault();
              event.stopPropagation();
              setOpen(false);
              buttonRef.current?.focus();
            }
          }}
          className={`pop-in shadow-pop absolute left-0 z-50 w-64 rounded-2xl border border-line bg-canvas p-3.5 ${
            up ? "bottom-full mb-1.5 origin-bottom-left" : "top-full mt-1.5 origin-top-left"
          }`}
        >
          <div className="flex items-center justify-between">
            <p id={titleId} className="text-[14px] text-dim">
              Effort <span className="font-semibold text-fg">{label}</span>
            </p>
            <span
              title="Higher effort lets the model think longer: slower, and better on hard tasks."
              className="flex h-4 w-4 items-center justify-center rounded-full border border-line-strong text-[10px] leading-none text-faint"
            >
              ?
            </span>
          </div>

          <div className="mt-3 flex justify-between text-[12px] text-faint">
            <span>Faster</span>
            <span>Smarter</span>
          </div>

          <div className="relative mt-1.5 h-9 rounded-xl bg-hover has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-accent/70">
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
              ref={sliderRef}
              type="range"
              min={0}
              max={efforts.length - 1}
              step={1}
              value={Math.max(0, index)}
              disabled={efforts.length < 2}
              aria-label="Reasoning effort"
              aria-valuetext={label}
              onChange={(event) => pick(Number(event.target.value))}
              // With no level in use the slider rests at 0, so a click there changes nothing.
              onClick={(event) => {
                if (index === -1) pick(Number(event.currentTarget.value));
              }}
              className="absolute inset-0 m-0 h-full w-full opacity-0"
            />
          </div>

          {defaultEffort === undefined ? (
            // The provider names no default: the level is sent only once picked, and can
            // be handed back to the model.
            <div className="mt-2.5 flex items-center justify-between gap-3 text-[11.5px] leading-snug text-faint">
              <span>Some models have no reasoning control and may reject a level.</span>
              <button
                type="button"
                disabled={props.value === undefined}
                onClick={() => props.onChange(undefined)}
                className="shrink-0 rounded-md border border-line-strong px-2 py-1 text-dim hover:bg-hover hover:text-fg disabled:opacity-40"
              >
                Model default
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
