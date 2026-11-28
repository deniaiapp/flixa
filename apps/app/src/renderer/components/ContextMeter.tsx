import { useEffect, useId, useRef, useState } from "react";
import type { ContextPart, ProviderKind } from "../../shared/types";
import type { ThreadContext } from "../lib/context";
import { formatTokens } from "../lib/format";
import { useLastValue, usePresence } from "../lib/use-presence";

/** What happens when the context is full, which differs by kind of provider. */
const WHEN_FULL: Readonly<Record<ProviderKind, string>> = {
  flixa: "Flixa summarizes the earlier conversation when it is full.",
  agent: "The agent manages its own context.",
  api: "Nothing is summarized: start a new thread before it is full.",
};

const RADIUS = 6;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

/** The parts' colors in the bar and the list, in turn; room kept free is gray instead. */
const PART_TONES = [
  "bg-accent",
  "bg-sky-500",
  "bg-violet-500",
  "bg-emerald-500",
  "bg-amber-500",
  "bg-rose-500",
  "bg-teal-500",
  "bg-indigo-400",
  "bg-lime-500",
] as const;

const RESERVED_TONE = "bg-line-strong";

function toneOf(part: ContextPart, index: number): string {
  return part.reserved ? RESERVED_TONE : (PART_TONES[index % PART_TONES.length] ?? "bg-accent");
}

/** One sentence for the tooltip: `84.2K of 200K tokens in context (42%)`. */
export function describeContext(context: ThreadContext): string {
  return context.limit === undefined || context.percent === undefined
    ? `${formatTokens(context.tokens)} tokens in context`
    : `${formatTokens(context.tokens)} of ${formatTokens(context.limit)} tokens in context (${Math.round(context.percent)}%)`;
}

/** `12.3%`, `0.4%`, `<0.1%`: a share small enough to matter is not shown as nothing. */
function formatShare(tokens: number, of: number): string {
  const share = (tokens / of) * 100;
  if (share > 0 && share < 0.1) {
    return "<0.1%";
  }
  return `${share >= 10 ? Math.round(share) : Number(share.toFixed(1))}%`;
}

/**
 * The rows of the breakdown: the parts, largest first, with room the agent keeps free after
 * them. Without parts, the context is one row.
 */
export function contextRows(context: ThreadContext): ContextPart[] {
  const parts = context.parts?.length
    ? [...context.parts].sort(
        (a, b) => Number(a.reserved ?? false) - Number(b.reserved ?? false) || b.tokens - a.tokens,
      )
    : [{ label: "Conversation", tokens: context.tokens }];
  return parts;
}

function Breakdown({
  context,
  providerKind,
}: {
  context: ThreadContext;
  providerKind: ProviderKind;
}) {
  const rows = contextRows(context);
  const taken = rows.reduce((total, row) => total + row.tokens, 0);
  // The parts are measured against the window, or against themselves when there is none.
  const whole = Math.max(context.limit ?? 0, taken, 1);
  const free = context.limit === undefined ? 0 : Math.max(context.limit - taken, 0);
  return (
    <>
      <div className="flex items-baseline justify-between gap-3 px-3 pt-3">
        <span className="text-[13px] font-medium">Context</span>
        <span className="text-[12px] text-dim tabular-nums">
          {formatTokens(context.tokens)}
          {context.limit === undefined ? " tokens" : ` / ${formatTokens(context.limit)}`}
          {context.percent === undefined ? "" : ` · ${Math.round(context.percent)}%`}
        </span>
      </div>
      <div className="mx-3 mt-2 flex h-2 overflow-hidden rounded-full bg-hover" aria-hidden="true">
        {rows.map((row, index) => (
          <span
            key={row.label}
            className={`block h-full ${toneOf(row, index)}`}
            style={{ width: `${(row.tokens / whole) * 100}%` }}
          />
        ))}
      </div>
      <table className="mt-2 w-full text-[12px]">
        <tbody>
          {rows.map((row, index) => (
            <tr key={row.label}>
              <td className="py-1 pl-3">
                <span className="flex items-center gap-2">
                  <span className={`h-2 w-2 shrink-0 rounded-full ${toneOf(row, index)}`} />
                  <span className={row.reserved ? "text-dim" : ""}>{row.label}</span>
                </span>
              </td>
              <td className="py-1 pl-3 text-right text-dim tabular-nums">
                {formatTokens(row.tokens)}
              </td>
              <td className="w-14 py-1 pr-3 pl-2 text-right text-faint tabular-nums">
                {formatShare(row.tokens, whole)}
              </td>
            </tr>
          ))}
          {context.limit === undefined ? null : (
            <tr>
              <td className="py-1 pl-3">
                <span className="flex items-center gap-2 text-dim">
                  <span className="h-2 w-2 shrink-0 rounded-full border border-line-strong" />
                  Free
                </span>
              </td>
              <td className="py-1 pl-3 text-right text-dim tabular-nums">{formatTokens(free)}</td>
              <td className="w-14 py-1 pr-3 pl-2 text-right text-faint tabular-nums">
                {formatShare(free, whole)}
              </td>
            </tr>
          )}
        </tbody>
      </table>
      <p className="mt-1 border-t border-line px-3 py-2 text-[11.5px] leading-relaxed text-faint">
        {context.parts?.length
          ? context.partsEstimated
            ? "The shares are estimated from the conversation's text, as of the last finished turn. "
            : "Counted by the agent at the end of the last turn. "
          : "This provider does not say what its context is made of. "}
        {WHEN_FULL[providerKind]}
      </p>
    </>
  );
}

/**
 * How full the thread's context is, for the row under the message box: a ring and the
 * share used, or the token count alone when no limit is known. Click it for what the
 * context is made of.
 */
export function ContextMeter({
  context,
  providerKind,
}: {
  context: ThreadContext | null;
  providerKind: ProviderKind;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const panelId = useId();
  const panel = usePresence(open && context !== null);
  // What it showed, while it plays its way out.
  const shown = useLastValue(context);

  useEffect(() => {
    if (!open) {
      return;
    }
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  if (!context) {
    return null;
  }
  const percent = context.percent;
  const tone =
    percent === undefined || percent < 75
      ? "text-accent"
      : percent < 95
        ? "text-amber-500"
        : "text-red-500";
  return (
    <div ref={rootRef} className="relative ml-auto flex shrink-0">
      <button
        type="button"
        aria-label={`${describeContext(context)}. Show what it is made of`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        data-tooltip={
          open ? undefined : `${describeContext(context)}\nClick for what it is made of`
        }
        onClick={() => setOpen((value) => !value)}
        className={`flex h-7 items-center gap-1.5 rounded-md px-1.5 text-[12px] tabular-nums hover:bg-hover hover:text-fg ${
          open ? "bg-hover text-fg" : "text-dim"
        }`}
      >
        {percent === undefined ? (
          `${formatTokens(context.tokens)} tokens`
        ) : (
          <>
            <svg aria-hidden="true" viewBox="0 0 16 16" className="h-3.5 w-3.5 -rotate-90">
              <circle
                cx="8"
                cy="8"
                r={RADIUS}
                fill="none"
                strokeWidth="2"
                className="stroke-hover"
              />
              <circle
                cx="8"
                cy="8"
                r={RADIUS}
                fill="none"
                strokeWidth="2"
                strokeLinecap="round"
                stroke="currentColor"
                strokeDasharray={CIRCUMFERENCE}
                strokeDashoffset={CIRCUMFERENCE * (1 - percent / 100)}
                className={tone}
              />
            </svg>
            {Math.round(percent)}%
          </>
        )}
      </button>
      {panel.mounted && shown ? (
        <div
          id={panelId}
          role="dialog"
          aria-label="Context"
          inert={panel.closing}
          className={`${panel.closing ? "pop-out" : "pop-in"} shadow-pop absolute right-0 bottom-full z-50 mb-1.5 w-80 origin-bottom-right rounded-xl border border-line bg-canvas`}
        >
          <Breakdown context={shown} providerKind={providerKind} />
        </div>
      ) : null}
    </div>
  );
}
