import { useEffect, useState } from "react";
import {
  baseProviderId,
  type AgentUsage,
  USAGE_PRODUCTS,
  type FlixaUsage,
  type ProviderId,
  type UsageProduct,
  type UsageWindow,
} from "../../shared/types";
import { api } from "../lib/api";
import { formatUsd, PLAN_LABELS } from "../lib/format";
import { messagesFor, useMessages, type Translator } from "../lib/i18n";
import { usageMessages } from "../messages/usage";
import { RefreshIcon, SpinnerIcon } from "./Icons";

type UsageTranslator = Translator<keyof typeof usageMessages.en>;

/** The usage last loaded, shown until a fresh read arrives so the meter does not pop in. */
let lastUsage: FlixaUsage | null = null;

/**
 * Usage as a view has it: what was last read, and `refresh`, which reads it again now
 * (the user asked; `refreshing` until the answer is there).
 */
export interface UsageRead<T> {
  usage: T | null;
  refresh: () => void;
  refreshing: boolean;
}

/**
 * The signed-in Deni AI account's plan and usage pool. Reloads when `refreshKey`
 * changes (after sign-in, and after each run), and when the user asks. Null while
 * loading, when signed out, or when the request fails: usage is extra information and
 * never blocks the view. A read the user asked for that fails leaves what was shown.
 */
export function useFlixaUsage(enabled: boolean, refreshKey: unknown): UsageRead<FlixaUsage> {
  const [usage, setUsage] = useState<FlixaUsage | null>(lastUsage);
  const [refreshing, setRefreshing] = useState(false);
  const refresh = () => {
    setRefreshing(true);
    api
      .flixaUsage()
      .then(
        (next) => {
          lastUsage = next;
          setUsage(next);
        },
        () => undefined,
      )
      .finally(() => setRefreshing(false));
  };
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
  return { usage: enabled ? usage : null, refresh, refreshing };
}

function formatResetDate(periodEnd: string | null, t: UsageTranslator): string | null {
  if (!periodEnd) {
    return null;
  }
  const date = new Date(periodEnd);
  return Number.isNaN(date.getTime())
    ? null
    : date.toLocaleDateString(t.locale, { month: "short", day: "numeric" });
}

/** The products' names, which are the same in every language. */
export const PRODUCT_LABELS: Readonly<Record<UsageProduct, string>> = {
  flixa: "Flixa",
  chat: "Chat",
  run: "Run",
};

/** Each product's color in a usage bar. Flixa, what this app spends, has the app's own. */
const PRODUCT_TONES: Readonly<Record<UsageProduct, string>> = {
  flixa: "bg-accent",
  chat: "bg-sky-500",
  run: "bg-violet-500",
};

/**
 * The pool's bar: one stretch per product when the server says who spent what, else one
 * for all of it. `tone` colors the single stretch.
 */
export function UsageBar({
  usage,
  tone = "bg-accent",
  className,
}: {
  usage: FlixaUsage;
  tone?: string;
  className: string;
}) {
  const t = useMessages(usageMessages);
  const percent = usage.usedPercent ?? 0;
  const { products, usedUsd } = usage;
  return (
    <span
      role="progressbar"
      aria-label={t("usageThisPeriod")}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(percent)}
      className={`flex overflow-hidden rounded-full bg-hover ${className}`}
    >
      {products && usedUsd > 0 ? (
        USAGE_PRODUCTS.map((product) => (
          <span
            key={product}
            className={`block h-full ${PRODUCT_TONES[product]}`}
            style={{ width: `${(percent * products[product]) / usedUsd}%` }}
          />
        ))
      ) : (
        <span className={`block h-full rounded-full ${tone}`} style={{ width: `${percent}%` }} />
      )}
    </span>
  );
}

/** What each product spent, for under a bar: a dot in its color, its name, and the amount. */
export function UsageLegend({ usage }: { usage: FlixaUsage }) {
  const { products } = usage;
  if (!products) {
    return null;
  }
  return (
    <span className="flex flex-wrap gap-x-4 gap-y-1 text-ui-12 text-dim">
      {USAGE_PRODUCTS.map((product) => (
        <span key={product} className="flex items-center gap-1.5">
          <span className={`h-2 w-2 rounded-full ${PRODUCT_TONES[product]}`} />
          {PRODUCT_LABELS[product]}
          <span className="tabular-nums">{formatUsd(products[product])}</span>
        </span>
      ))}
    </span>
  );
}

/** `Flixa $3.40 · Chat $1.20 · Run $0.10`; null when the server does not say. */
export function describeProducts(usage: FlixaUsage): string | null {
  const { products } = usage;
  return products
    ? USAGE_PRODUCTS.map(
        (product) => `${PRODUCT_LABELS[product]} ${formatUsd(products[product])}`,
      ).join(" · ")
    : null;
}

/** One sentence for tooltips and Settings: plan, spend, and when the pool resets. */
export function describeUsage(
  usage: FlixaUsage,
  t: UsageTranslator = messagesFor(usageMessages),
): string {
  const plan = t(usage.isTeam ? "teamPlanName" : "planName", { plan: PLAN_LABELS[usage.plan] });
  const spend =
    usage.limitUsd === null
      ? t("used", { amount: formatUsd(usage.usedUsd) })
      : t("usedOf", { amount: formatUsd(usage.usedUsd), limit: formatUsd(usage.limitUsd) });
  const reset = formatResetDate(usage.periodEnd, t);
  return [plan, spend, ...(reset ? [t("resets", { date: reset })] : [])].join(" · ");
}

/** Usage last loaded for each agent, shown until a fresh read arrives. */
const lastAgentUsage = new Map<ProviderId, AgentUsage | null>();

/**
 * How much of its plan's limits an agent's account has used. Reloads when `refreshKey`
 * changes (each run's start and end), and when the user asks: the agent then reads it
 * anew (Claude Code otherwise gives what it last reported). Null for other providers
 * (`reports` is false for them), and while the agent has reported nothing.
 */
export function useAgentUsage(
  provider: ProviderId,
  refreshKey: unknown,
): UsageRead<AgentUsage> & { reports: boolean } {
  const base = baseProviderId(provider);
  const enabled = base === "codex" || base === "claude-code";
  const [loaded, setLoaded] = useState<{ provider: ProviderId; usage: AgentUsage | null } | null>(
    null,
  );
  const [refreshing, setRefreshing] = useState<ProviderId | null>(null);
  const refresh = () => {
    setRefreshing(provider);
    api
      .agentUsage(provider, true)
      .then(
        (usage) => {
          lastAgentUsage.set(provider, usage);
          setLoaded({ provider, usage });
        },
        () => undefined,
      )
      .finally(() => setRefreshing((current) => (current === provider ? null : current)));
  };
  useEffect(() => {
    if (!enabled) {
      return;
    }
    let cancelled = false;
    api.agentUsage(provider).then(
      (usage) => {
        lastAgentUsage.set(provider, usage);
        if (!cancelled) setLoaded({ provider, usage });
      },
      () => {
        if (!cancelled) setLoaded({ provider, usage: null });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [enabled, provider, refreshKey]);
  return {
    usage: !enabled
      ? null
      : loaded?.provider === provider
        ? loaded.usage
        : (lastAgentUsage.get(provider) ?? null),
    refresh,
    refreshing: refreshing === provider,
    reports: enabled,
  };
}

/** `5h`, `7d`, `90m`: how long a limit's window is. */
export function formatWindow(
  minutes: number | null,
  t: UsageTranslator = messagesFor(usageMessages),
): string {
  if (minutes === null) {
    return t("windowLimit");
  }
  if (minutes % 1440 === 0) {
    return t("windowDays", { count: minutes / 1440 });
  }
  return minutes % 60 === 0
    ? t("windowHours", { count: minutes / 60 })
    : t("windowMinutes", { count: minutes });
}

/** When a window ends: the time of day when that is within a day, else the date. */
function formatReset(resetsAt: string | null, now: number, t: UsageTranslator): string | null {
  const time = resetsAt ? Date.parse(resetsAt) : Number.NaN;
  if (Number.isNaN(time)) {
    return null;
  }
  const date = new Date(time);
  return time - now < 24 * 60 * 60 * 1000
    ? date.toLocaleTimeString(t.locale, { hour: "numeric", minute: "2-digit" })
    : date.toLocaleDateString(t.locale, { month: "short", day: "numeric" });
}

/** What a limit is called in the top bar: its length, or the model it is for (`Fable`). */
export function windowName(
  window: Pick<UsageWindow, "minutes" | "label">,
  t: UsageTranslator = messagesFor(usageMessages),
): string {
  return window.label ?? formatWindow(window.minutes, t);
}

/**
 * One line per limit for the tooltip: `5h limit: 23% used · resets 2:10 PM`, and
 * `Fable 7d limit: …` for a model's own.
 */
export function describeAgentUsage(
  usage: AgentUsage,
  now: number = Date.now(),
  t: UsageTranslator = messagesFor(usageMessages),
): string {
  const lines = usage.windows.map((window) => {
    const reset = formatReset(window.resetsAt, now, t);
    const percent = Math.round(window.usedPercent);
    // A limit without a length is a whole sentence of its own: "the limit of the limit"
    // reads wrong in a language that does not write it the way English does.
    const used =
      window.minutes === null
        ? window.label
          ? t("modelLimitUsed", { label: window.label, percent })
          : t("unnamedLimitUsed", { percent })
        : t("limitUsed", {
            name: `${window.label ? `${window.label} ` : ""}${formatWindow(window.minutes, t)}`,
            percent,
          });
    return [used, ...(reset ? [t("resets", { date: reset })] : [])].join(" · ");
  });
  return [...(usage.plan ? [t("planName", { plan: usage.plan })] : []), ...lines].join("\n");
}

/** The mark at a meter's end: it turns while the usage is read again. */
function RefreshMark({ refreshing }: { refreshing: boolean }) {
  return refreshing ? (
    <SpinnerIcon className="h-3 w-3 text-accent" />
  ) : (
    <RefreshIcon className="h-3 w-3 text-faint opacity-0 group-hover/usage:opacity-100 group-focus-visible/usage:opacity-100" />
  );
}

const METER_CLASS =
  "group/usage no-drag flex h-7 shrink-0 items-center rounded-md px-2 text-ui-12 text-dim hover:bg-hover disabled:hover:bg-transparent @max-[26rem]/topbar:hidden";

/** How many limits the top bar has room for; the tooltip lists them all. */
const MAX_SHOWN_WINDOWS = 3;

/**
 * An agent's plan limits for the top bar: each window with a bar and the share used (the
 * plan's two, and the first model with a weekly limit of its own).
 * `label`: the provider's name, for the tooltip. A click reads the usage again; an agent
 * that has reported none yet (Claude Code before its first turn) shows the button alone.
 */
export function AgentUsageMeter({
  read,
  provider,
  label,
}: {
  read: UsageRead<AgentUsage> & { reports: boolean };
  provider: ProviderId;
  label: string;
}) {
  const t = useMessages(usageMessages);
  const { usage, refresh, refreshing } = read;
  if (!read.reports) {
    return null;
  }
  // A click makes Claude Code ask Anthropic: said before it is clicked.
  const notice =
    baseProviderId(provider) === "claude-code" ? `\n${t("claudeReadsFromAnthropic")}` : "";
  if (!usage || usage.windows.length === 0) {
    return (
      <button
        type="button"
        onClick={refresh}
        disabled={refreshing}
        aria-label={t("readPlanUsage", { label })}
        data-tooltip={`${t("readPlanUsage", { label })}${notice}`}
        className={METER_CLASS}
      >
        {refreshing ? (
          <SpinnerIcon className="h-3.5 w-3.5 text-accent" />
        ) : (
          <RefreshIcon className="h-3.5 w-3.5" />
        )}
      </button>
    );
  }
  const readAt = new Date(usage.readAt).toLocaleTimeString(t.locale, {
    hour: "numeric",
    minute: "2-digit",
  });
  return (
    <button
      type="button"
      onClick={refresh}
      disabled={refreshing}
      className={`${METER_CLASS} gap-2.5`}
      data-tooltip={`${label}\n${describeAgentUsage(usage, Date.now(), t)}\n${t("readAt", { time: readAt })} · ${t("clickToRefresh")}${notice}`}
    >
      {usage.windows.slice(0, MAX_SHOWN_WINDOWS).map((window) => {
        const percent = window.usedPercent;
        const tone = percent < 75 ? "bg-accent" : percent < 95 ? "bg-amber-500" : "bg-red-500";
        return (
          <span
            key={`${window.minutes ?? "limit"}:${window.label ?? ""}`}
            className="flex items-center gap-1.5"
          >
            <span className="font-medium">{windowName(window, t)}</span>
            <span
              role="progressbar"
              aria-label={t("limitUsedLabel", { name: windowName(window, t) })}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(percent)}
              className="h-1.5 w-10 overflow-hidden rounded-full bg-hover @max-[40rem]/topbar:hidden"
            >
              <span
                className={`block h-full rounded-full ${tone}`}
                style={{ width: `${percent}%` }}
              />
            </span>
            <span className="tabular-nums">{Math.round(percent)}%</span>
          </span>
        );
      })}
      <RefreshMark refreshing={refreshing} />
    </button>
  );
}

/**
 * Compact usage readout for the top bar: plan, a bar, and the share of the pool used. A
 * click reads it again.
 */
export function UsageMeter({ read }: { read: UsageRead<FlixaUsage> }) {
  const t = useMessages(usageMessages);
  const { usage, refresh, refreshing } = read;
  if (!usage) {
    return null;
  }
  const percent = usage.usedPercent;
  const tone =
    percent === null || percent < 75 ? "bg-accent" : percent < 95 ? "bg-amber-500" : "bg-red-500";
  return (
    <button
      type="button"
      onClick={refresh}
      disabled={refreshing}
      className={`${METER_CLASS} gap-2`}
      data-tooltip={`${describeUsage(usage, t)}\n${describeProducts(usage) ?? t("sharedPool")}\n${t("clickToRefresh")}`}
    >
      <span className="font-medium">{PLAN_LABELS[usage.plan]}</span>
      {percent === null ? (
        <span className="tabular-nums">{t("used", { amount: formatUsd(usage.usedUsd) })}</span>
      ) : (
        <>
          <UsageBar usage={usage} tone={tone} className="h-1.5 w-16 @max-[40rem]/topbar:hidden" />
          {/* The bar's colors are the products'; the number says when the pool runs low. */}
          <span
            className={`tabular-nums ${percent < 75 ? "" : percent < 95 ? "text-amber-500" : "text-red-500"}`}
          >
            {Math.round(percent)}%
          </span>
        </>
      )}
      <RefreshMark refreshing={refreshing} />
    </button>
  );
}
