import { useEffect, useState } from "react";
import type { FlixaUsage } from "../../shared/types";
import { api } from "../lib/api";
import { formatUsd, PLAN_LABELS } from "../lib/format";

/** The usage last loaded, shown until a fresh read arrives so the meter does not pop in. */
let lastUsage: FlixaUsage | null = null;

/**
 * The signed-in Deni AI account's plan and usage pool. Reloads when `refreshKey`
 * changes (after sign-in, and after each run). Null while loading, when signed out, or
 * when the request fails: usage is extra information and never blocks the view.
 */
export function useFlixaUsage(enabled: boolean, refreshKey: unknown): FlixaUsage | null {
  const [usage, setUsage] = useState<FlixaUsage | null>(lastUsage);
  useEffect(() => {
    if (!enabled) {
      return;
    }
    let cancelled = false;
    api.flixaUsage().then(
      (next) => {
        lastUsage = next;
        if (!cancelled) setUsage(next);
      },
      () => {
        lastUsage = null;
        if (!cancelled) setUsage(null);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [enabled, refreshKey]);
  return enabled ? usage : null;
}

function formatResetDate(periodEnd: string | null): string | null {
  if (!periodEnd) {
    return null;
  }
  const date = new Date(periodEnd);
  return Number.isNaN(date.getTime())
    ? null
    : date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/** One sentence for tooltips and Settings: plan, spend, and when the pool resets. */
export function describeUsage(usage: FlixaUsage): string {
  const plan = `${PLAN_LABELS[usage.plan]}${usage.isTeam ? " (team)" : ""} plan`;
  const spend =
    usage.limitUsd === null
      ? `${formatUsd(usage.usedUsd)} used`
      : `${formatUsd(usage.usedUsd)} of ${formatUsd(usage.limitUsd)} used`;
  const reset = formatResetDate(usage.periodEnd);
  return `${plan} · ${spend}${reset ? ` · resets ${reset}` : ""}`;
}

/** Compact usage readout for the top bar: plan, a bar, and the share of the pool used. */
export function UsageMeter({ usage }: { usage: FlixaUsage | null }) {
  if (!usage) {
    return null;
  }
  const percent = usage.usedPercent;
  const tone =
    percent === null || percent < 75 ? "bg-accent" : percent < 95 ? "bg-amber-500" : "bg-red-500";
  return (
    <div
      className="no-drag flex h-7 shrink-0 items-center gap-2 rounded-md px-2 text-[12px] text-dim"
      title={`${describeUsage(usage)}. Shared with Deni AI chat and Deni Run.`}
    >
      <span className="font-medium">{PLAN_LABELS[usage.plan]}</span>
      {percent === null ? (
        <span className="tabular-nums">{formatUsd(usage.usedUsd)} used</span>
      ) : (
        <>
          <span
            role="progressbar"
            aria-label="Usage this period"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(percent)}
            className="h-1.5 w-16 overflow-hidden rounded-full bg-hover"
          >
            <span
              className={`block h-full rounded-full ${tone}`}
              style={{ width: `${percent}%` }}
            />
          </span>
          <span className="tabular-nums">{Math.round(percent)}%</span>
        </>
      )}
    </div>
  );
}
