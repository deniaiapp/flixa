import type { AgentUsage, UsageWindow } from "../../shared/types";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function finite(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function percent(value: number): number {
  return Math.max(0, Math.min(100, value));
}

/** A reset time in seconds since 1970, as both agents give it. */
function resetTime(seconds: unknown): string | null {
  const value = finite(seconds);
  return value === undefined || value <= 0 ? null : new Date(value * 1000).toISOString();
}

function byLength(windows: UsageWindow[]): UsageWindow[] {
  return windows.toSorted((a, b) => (a.minutes ?? Infinity) - (b.minutes ?? Infinity));
}

/** The windows of Claude's plan limits this app shows, in minutes. */
const CLAUDE_WINDOWS: Readonly<Record<string, number>> = {
  five_hour: 5 * 60,
  seven_day: 7 * 24 * 60,
};

/** Claude Code gives the share used as a fraction of 1. */
function claudeWindow(name: string, value: unknown): UsageWindow | null {
  const minutes = CLAUDE_WINDOWS[name];
  const used = isRecord(value) ? finite(value["utilization"]) : undefined;
  if (minutes === undefined || !isRecord(value) || used === undefined) {
    return null;
  }
  return { minutes, usedPercent: percent(used * 100), resetsAt: resetTime(value["resetsAt"]) };
}

/**
 * Plan usage from a Claude Code `rate_limit_event`: Claude Code sends one with the replies of
 * a claude.ai plan. Both windows are in `unifiedWindows` where Claude Code sends it; the
 * typed fields name only the window nearest its limit. Null when the event has no usage.
 */
export function claudeUsage(info: unknown, now: number = Date.now()): AgentUsage | null {
  if (!isRecord(info)) {
    return null;
  }
  const unified = info["unifiedWindows"];
  const windows = isRecord(unified)
    ? Object.entries(unified).flatMap(([name, value]) => claudeWindow(name, value) ?? [])
    : [];
  if (windows.length === 0 && typeof info["rateLimitType"] === "string") {
    const single = claudeWindow(info["rateLimitType"], info);
    if (single) {
      windows.push(single);
    }
  }
  return windows.length === 0 ? null : { windows: byLength(windows), readAt: now };
}

function codexWindow(value: unknown): UsageWindow | null {
  const used = isRecord(value) ? finite(value["usedPercent"]) : undefined;
  if (!isRecord(value) || used === undefined) {
    return null;
  }
  return {
    minutes: finite(value["windowDurationMins"]) ?? null,
    usedPercent: percent(used),
    resetsAt: resetTime(value["resetsAt"]),
  };
}

/** Plan usage from a Codex `RateLimitSnapshot` (`account/rateLimits/read` and `…/updated`). */
export function codexUsage(snapshot: unknown, now: number = Date.now()): AgentUsage | null {
  if (!isRecord(snapshot)) {
    return null;
  }
  const windows = [snapshot["primary"], snapshot["secondary"]].flatMap(
    (value) => codexWindow(value) ?? [],
  );
  if (windows.length === 0) {
    return null;
  }
  const plan = snapshot["planType"];
  return {
    ...(typeof plan === "string" && plan ? { plan } : {}),
    windows: byLength(windows),
    readAt: now,
  };
}

/**
 * What is known after a newer report: a report may leave windows or the plan out (Codex's
 * rolling updates, a Claude Code event with one window), and those keep their last values.
 */
export function mergeUsage(known: AgentUsage | null, next: AgentUsage | null): AgentUsage | null {
  if (!known || !next) {
    return next ?? known;
  }
  const kept = known.windows.filter(
    (window) => !next.windows.some((other) => other.minutes === window.minutes),
  );
  return {
    ...(next.plan || known.plan ? { plan: next.plan ?? known.plan } : {}),
    windows: byLength([...kept, ...next.windows]),
    readAt: next.readAt,
  };
}

/** Usage read a while ago, as it stands now: a window that has reset since is empty again. */
export function currentUsage(
  usage: AgentUsage | null,
  now: number = Date.now(),
): AgentUsage | null {
  if (!usage) {
    return null;
  }
  return {
    ...usage,
    windows: usage.windows.map((window) =>
      window.resetsAt && Date.parse(window.resetsAt) <= now
        ? { ...window, usedPercent: 0, resetsAt: null }
        : window,
    ),
  };
}
