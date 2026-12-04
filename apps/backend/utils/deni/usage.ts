import { getDeniPool } from "./db";
import { isEducationalEmail } from "./education";
import type { DeniUsageInfo, BillingRow, UsageQuotaRow } from "./types";
import type { ModelCategory } from "./models";

export type UsageTier = "free" | "go" | "plus" | "pro";
/** The only quota unit: pool usage units (1M units = $0.50). */
export type UsageUnit = "units";

// Active billing statuses
const ACTIVE_STATUSES = ["active", "trialing", "past_due", "incomplete", "unpaid", "paid"];

const BILLING_PRIORITY_ORDER = `CASE
  WHEN status IN ('active', 'trialing', 'past_due', 'incomplete', 'unpaid', 'paid') THEN 0
  WHEN status = 'canceled' AND current_period_end IS NOT NULL AND current_period_end > NOW() THEN 1
  ELSE 2
END`;

// One monthly pool per plan, shared by Deni AI chat, Flixa, and Deni Run. Must match
// deni-ai's packages/billing/src/usage-pool.ts: the pool is priced in USD, and weighted
// tokens and Deni Run's cost are both counted in usage units (1M units = $0.50).
// A paid plan's own pool can differ: see planPoolUsd.
const USAGE_POOL_USD: Record<UsageTier, number> = {
  free: 10,
  go: 30,
  plus: 70,
  pro: 150,
};
/**
 * When the Plus and Pro pools went from $100 / $200 to $70 / $150. A plan whose billing
 * period (a month, or a year on yearly plans) started before this instant keeps the old
 * pool until that period ends.
 */
const USAGE_POOL_CHANGE_AT = new Date("2026-12-01T00:00:00+09:00");
const LEGACY_USAGE_POOL_USD: Record<"plus" | "pro", number> = { plus: 100, pro: 200 };

// The Max plan (max_flex_monthly): the subscriber chooses the amount, stored as
// billing.plan_quantity (12 to 30). Its pool follows the amount and its other limits
// are those of Pro. Must match deni-ai's packages/billing/src/max-plan.ts.
const MAX_PLAN_ID = "max_flex_monthly";
const MAX_PLAN_MIN_QUANTITY = 12;
const MAX_PLAN_MAX_QUANTITY = 30;
const MAX_PLAN_FULL_RATE_QUANTITY = 20;
const MAX_PLAN_BASE_POOL_USD = 200;
const MAX_PLAN_FULL_RATE_USD = 10;
const MAX_PLAN_REDUCED_RATE_USD = 5;
const VERIFIED_FREE_POOL_USD = 15;
const FLAGGED_FREE_POOL_USD = 2;
const USAGE_UNITS_PER_USD = 2_000_000;
/** Deni Run's ledger (product_usage, product 'run') is in micro-dollars. */
const USAGE_UNITS_PER_USD_MICRO = USAGE_UNITS_PER_USD / 1_000_000;

export const USAGE_UNIT: UsageUnit = "units";

/**
 * One usage period of the shared pool. `end` is when the pool resets and identifies
 * the period: a quota row belongs to it only while its `period_end` equals `end`.
 * `start` is the period's `product_usage.period_start` key, one month before `end`.
 * Must match deni-ai's `packages/billing/src/usage-period.ts`.
 */
export interface UsageWindow {
  start: Date;
  end: Date;
}

/** `at` moved by whole UTC months, the day clamped to the month's last (Jan 31 + 1 = Feb 28). */
function addUtcMonths(at: Date, months: number): Date {
  const month = at.getUTCMonth() + months;
  const lastDay = new Date(Date.UTC(at.getUTCFullYear(), month + 1, 0)).getUTCDate();
  return new Date(
    Date.UTC(
      at.getUTCFullYear(),
      month,
      Math.min(at.getUTCDate(), lastDay),
      at.getUTCHours(),
      at.getUTCMinutes(),
      at.getUTCSeconds(),
      at.getUTCMilliseconds(),
    ),
  );
}

/**
 * The usage period `at` falls in. A paid plan's pool follows its billing cycle:
 * `cycleEnd` is `billing.current_period_end` and the pool resets on every monthly step
 * from it (a yearly plan still gets a pool per month). Without a paid plan (`cycleEnd`
 * null: Free, education Go) the period is the UTC calendar month.
 */
export function usagePeriodAt(cycleEnd: Date | null | undefined, at: Date): UsageWindow {
  let end: Date;
  if (!cycleEnd) {
    end = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + 1, 1));
  } else {
    let steps =
      (at.getUTCFullYear() - cycleEnd.getUTCFullYear()) * 12 +
      (at.getUTCMonth() - cycleEnd.getUTCMonth());
    while (addUtcMonths(cycleEnd, steps) <= at) steps++;
    while (addUtcMonths(cycleEnd, steps - 1) > at) steps--;
    end = addUtcMonths(cycleEnd, steps);
  }
  return { start: addUtcMonths(end, -1), end };
}

/** Whether `quantity` is an amount Max can be bought at. */
function isMaxPlanQuantity(quantity: number | null | undefined): quantity is number {
  return (
    typeof quantity === "number" &&
    Number.isInteger(quantity) &&
    quantity >= MAX_PLAN_MIN_QUANTITY &&
    quantity <= MAX_PLAN_MAX_QUANTITY
  );
}

/**
 * The tier whose limits a personal plan carries. Max is `pro`; at a quantity it is not
 * sold at (a subscription edited outside the app) it counts as Free. The Max plans of
 * an earlier line-up (max_monthly, max_yearly) and unknown plans are Free.
 */
export function planTier(planId: string | null | undefined, quantity?: number | null): UsageTier {
  if (planId === MAX_PLAN_ID) return isMaxPlanQuantity(quantity) ? "pro" : "free";
  if (planId?.startsWith("pro")) return "pro";
  if (planId?.startsWith("plus")) return "plus";
  if (planId?.startsWith("go_")) return "go";
  return "free";
}

/**
 * The monthly pool in USD of a paid plan; null when the plan carries no paid pool.
 * Must match deni-ai's packages/billing/src/plan-pool.ts.
 *
 * - Go: its fixed pool.
 * - Plus, Pro and team plans: the current pool, or the pool from before
 *   USAGE_POOL_CHANGE_AT while the billing period that started before it runs.
 * - Max: $200 at 12, $10 more per unit up to 20 ($280), $5 more per unit from there
 *   ($330 at 30).
 */
export function planPoolUsd(
  plan: { planId: string | null | undefined; quantity?: number | null; cycleEnd?: Date | null },
  now: Date,
): number | null {
  const tier = planTier(plan.planId, plan.quantity);
  if (tier === "free") return null;
  if (plan.planId === MAX_PLAN_ID) {
    const quantity = plan.quantity!;
    return (
      MAX_PLAN_BASE_POOL_USD +
      (Math.min(quantity, MAX_PLAN_FULL_RATE_QUANTITY) - MAX_PLAN_MIN_QUANTITY) *
        MAX_PLAN_FULL_RATE_USD +
      Math.max(quantity - MAX_PLAN_FULL_RATE_QUANTITY, 0) * MAX_PLAN_REDUCED_RATE_USD
    );
  }
  if (tier === "go") return USAGE_POOL_USD.go;
  if (!plan.cycleEnd) return USAGE_POOL_USD[tier];
  // The start of the billing period that contains `now`; a renewal not recorded yet
  // is stepped over, as usagePeriodAt does.
  const months = plan.planId!.endsWith("_yearly") ? 12 : 1;
  let steps = 0;
  while (addUtcMonths(plan.cycleEnd, steps * months) <= now) steps++;
  const periodStart = addUtcMonths(plan.cycleEnd, (steps - 1) * months);
  return (periodStart < USAGE_POOL_CHANGE_AT ? LEGACY_USAGE_POOL_USD : USAGE_POOL_USD)[tier];
}

function getPoolUnits(
  tier: UsageTier,
  hasVerifiedPaymentMethod: boolean,
  signupFlagged: boolean,
  paidPoolUsd?: number | null,
): number {
  if (tier === "free" && hasVerifiedPaymentMethod) {
    return VERIFIED_FREE_POOL_USD * USAGE_UNITS_PER_USD;
  }
  if (tier === "free" && signupFlagged) {
    return FLAGGED_FREE_POOL_USD * USAGE_UNITS_PER_USD;
  }
  if (tier !== "free" && paidPoolUsd != null) return paidPoolUsd * USAGE_UNITS_PER_USD;
  return USAGE_POOL_USD[tier] * USAGE_UNITS_PER_USD;
}

interface PoolUsage {
  /** Current-period usage per quota category, in units. */
  quota: Record<ModelCategory, number>;
  /** Deni Run's spend this month, in units. */
  run: number;
  /**
   * What each product's model calls added to the quota rows this period, in units
   * (`product_usage`): Deni AI chat, Flixa, and Deni Run's model calls.
   */
  ledger: { chat: number; flixa: number; runQuota: number };
  signupFlagged: boolean;
}

/**
 * The pool's use by product, as the shared usage engine reports it (@deniai/billing
 * `getUsageSummary`): the quota rows hold what chat, Flixa and Deni Run's model calls
 * spent together, and the ledger says in which shares; Deni Run's browser and computer
 * time (`runUnits`) is its own. The three add up to the pool's total use.
 */
export function splitPoolUsage(
  quotaUsed: number,
  ledger: PoolUsage["ledger"],
  runUnits: number,
): { chat: number; flixa: number; run: number } {
  const ledgerUnits = ledger.chat + ledger.flixa + ledger.runQuota;
  const flixa = ledgerUnits > 0 ? Math.round((quotaUsed * ledger.flixa) / ledgerUnits) : 0;
  const runQuota = ledgerUnits > 0 ? Math.round((quotaUsed * ledger.runQuota) / ledgerUnits) : 0;
  return { chat: Math.max(quotaUsed - flixa - runQuota, 0), flixa, run: runQuota + runUnits };
}

/** Everything that draws on the shared pool in the usage period, read in one round trip. */
async function getPoolUsage(userId: string, period: UsageWindow): Promise<PoolUsage> {
  const result = await getDeniPool().query<{
    basic: string | number;
    premium: string | number;
    run_micros: string | number;
    chat_units: string | number;
    flixa_units: string | number;
    run_units: string | number;
    flagged: boolean;
  }>(
    `SELECT
       COALESCE((SELECT SUM(used) FROM usage_quota WHERE user_id = $1 AND category = 'basic'
         AND unit = 'units' AND period_end > NOW() AND period_end = $2), 0) AS basic,
       COALESCE((SELECT SUM(used) FROM usage_quota WHERE user_id = $1 AND category = 'premium'
         AND unit = 'units' AND period_end > NOW() AND period_end = $2), 0) AS premium,
       COALESCE((SELECT SUM(used) FROM product_usage WHERE user_id = $1 AND product = 'run'
         AND unit = 'usd_micros' AND period_start = $3), 0)
         AS run_micros,
       COALESCE((SELECT SUM(used) FROM product_usage WHERE user_id = $1 AND product = 'chat'
         AND unit = 'units' AND period_start = $3), 0) AS chat_units,
       COALESCE((SELECT SUM(used) FROM product_usage WHERE user_id = $1 AND product = 'flixa'
         AND unit = 'units' AND period_start = $3), 0) AS flixa_units,
       COALESCE((SELECT SUM(used) FROM product_usage WHERE user_id = $1 AND product = 'run'
         AND unit = 'units' AND period_start = $3), 0) AS run_units,
       EXISTS (SELECT 1 FROM signup_risk WHERE user_id = $1) AS flagged`,
    [userId, period.end, period.start],
  );
  const row = result.rows[0];
  return {
    quota: { basic: Number(row?.basic ?? 0), premium: Number(row?.premium ?? 0) },
    run: Math.round(Number(row?.run_micros ?? 0) * USAGE_UNITS_PER_USD_MICRO),
    ledger: {
      chat: Number(row?.chat_units ?? 0),
      flixa: Number(row?.flixa_units ?? 0),
      runQuota: Number(row?.run_units ?? 0),
    },
    signupFlagged: Boolean(row?.flagged),
  };
}

/** What the pool leaves for one category after the other category and Deni Run. */
async function getCategoryLimit(
  userId: string,
  category: ModelCategory,
  tier: UsageTier,
  hasVerifiedPaymentMethod: boolean,
  period: UsageWindow,
  paidPoolUsd?: number | null,
): Promise<number> {
  const usage = await getPoolUsage(userId, period);
  const other = category === "basic" ? usage.quota.premium : usage.quota.basic;
  const pool = getPoolUnits(tier, hasVerifiedPaymentMethod, usage.signupFlagged, paidPoolUsd);
  return Math.max(pool - other - usage.run, 0);
}

function getWebBaseUrl(): string {
  const baseUrl =
    process.env.DENI_WEB_BASE_URL ??
    process.env.FLIXA_WEB_BASE_URL ??
    process.env.WEB_BASE_URL ??
    "https://deniai.app";

  return baseUrl.replace(/\/+$/, "");
}

function buildWebUrl(pathOrUrl: string): string {
  if (/^https?:\/\//i.test(pathOrUrl)) {
    return pathOrUrl;
  }

  const path = pathOrUrl.startsWith("/") ? pathOrUrl : `/${pathOrUrl}`;
  return `${getWebBaseUrl()}${path}`;
}

export function getVerifyUrl(): string {
  return buildWebUrl(process.env.DENI_VERIFY_PATH ?? "/settings/billing");
}

export function getUpgradeUrl(): string {
  return buildWebUrl(process.env.DENI_UPGRADE_PATH ?? "/settings/billing");
}

function shouldResetUsageRow(
  quotaRow: Pick<UsageQuotaRow, "period_end" | "plan_tier" | "unit">,
  now: Date,
  tier: UsageTier,
  period: UsageWindow,
): boolean {
  // A row of another usage period: it ended, or the billing cycle moved.
  const isPeriodExpired =
    !quotaRow.period_end ||
    new Date(quotaRow.period_end) <= now ||
    new Date(quotaRow.period_end).getTime() !== period.end.getTime();
  const hasTierChanged = quotaRow.plan_tier !== tier;
  const hasUnitChanged = quotaRow.unit !== USAGE_UNIT;
  return Boolean(isPeriodExpired || hasTierChanged || hasUnitChanged);
}

/**
 * The end of the billing period the usage period follows: the paid plan in effect
 * (personal or team); null on Free and education Go, which keep the UTC calendar month.
 */
function getUsageCycleEnd(billing: BillingRow | null, paidTier: UsageTier): Date | null {
  if (paidTier === "free" || !billing?.current_period_end) return null;
  return new Date(billing.current_period_end);
}

/**
 * Determine tier from billing info
 */
function determineTier(billing: BillingRow | null, isTeam: boolean): UsageTier {
  if (!billing) return "free";

  const { plan_id, plan_quantity, status, current_period_end } = billing;

  // Check if billing is active
  const isActiveStatus = ACTIVE_STATUSES.includes(status);
  const isInGracePeriod =
    status === "canceled" && current_period_end && new Date(current_period_end) > new Date();
  const isActive = isActiveStatus || isInGracePeriod;

  if (!isActive) return "free";

  // Team billing (Pro for Teams) is pro.
  if (isTeam) return "pro";

  // Personal billing: Max carries Pro limits; the removed Max plans fall back to free.
  return planTier(plan_id, plan_quantity);
}

interface BillingProfile {
  billing: BillingRow | null;
  isTeam: boolean;
  tier: UsageTier;
  hasVerifiedPaymentMethod: boolean;
  /** See {@link getUsageCycleEnd}. */
  usageCycleEnd: Date | null;
  /** The monthly pool in USD of the paid plan in effect (planPoolUsd); null without one. */
  planPoolUsd: number | null;
  /** When this profile was read; a quota row started later was written with newer billing data. */
  fetchedAt: Date;
}

function getBillingCacheTtlMs(): number {
  const raw = process.env.FLIXA_BILLING_CACHE_TTL_MS;
  if (!raw) return 60_000;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 60_000;
}

const BILLING_CACHE_TTL_MS = getBillingCacheTtlMs();
const BILLING_CACHE_MAX_ENTRIES = 10_000;
const billingProfileCache = new Map<string, { profile: BillingProfile; expiresAt: number }>();
const billingProfileInFlight = new Map<string, Promise<BillingProfile>>();

async function hasEducationAccess(userId: string): Promise<boolean> {
  const result = await getDeniPool().query<{
    email: string;
    email_verified: boolean;
    is_anonymous: boolean | null;
  }>(`SELECT email, email_verified, is_anonymous FROM "user" WHERE id = $1`, [userId]);
  const row = result.rows[0];
  return Boolean(row && row.email_verified && !row.is_anonymous && isEducationalEmail(row.email));
}

/**
 * Fetch the user's billing rows and derive tier info.
 * Team and personal billing are selected in one query; no usage rows.
 */
async function fetchBillingProfile(userId: string): Promise<BillingProfile> {
  const pool = getDeniPool();
  const fetchedAt = new Date();

  // Fetch the highest-priority team and personal rows in one round trip. The
  // old sequential pair of queries made every billing-cache miss pay two DB
  // network round trips before quota checking could begin.
  const billingResult = await pool.query<BillingRow & { is_team: boolean }>(
    `WITH team_billing AS (
       SELECT b.plan_id, b.plan_quantity, b.status, b.current_period_end, b.max_mode_enabled,
              b.payment_method_fingerprint, b.card_verified_at,
              TRUE AS is_team
       FROM billing b
       INNER JOIN member m ON b.organization_id = m.organization_id
       WHERE m.user_id = $1
         AND b.organization_id IS NOT NULL
         AND b.plan_id LIKE 'pro_team%'
       ORDER BY ${BILLING_PRIORITY_ORDER.replaceAll("status", "b.status").replaceAll("current_period_end", "b.current_period_end")}, b.current_period_end DESC NULLS LAST
       LIMIT 1
     ), personal_billing AS (
       SELECT plan_id, plan_quantity, status, current_period_end, max_mode_enabled,
              payment_method_fingerprint, card_verified_at,
              FALSE AS is_team
       FROM billing
       WHERE user_id = $1 AND organization_id IS NULL
       ORDER BY ${BILLING_PRIORITY_ORDER}, current_period_end DESC NULLS LAST
       LIMIT 1
     )
     SELECT * FROM team_billing
     UNION ALL
     SELECT * FROM personal_billing`,
    [userId],
  );

  const teamBilling = billingResult.rows.find((row) => row.is_team);
  const personalBilling = billingResult.rows.find((row) => !row.is_team);

  // Determine which billing to use
  let billing: BillingRow | null = null;
  let isTeam = false;

  if (teamBilling) {
    const isActiveStatus = ACTIVE_STATUSES.includes(teamBilling.status);
    const isInGracePeriod =
      teamBilling.status === "canceled" &&
      teamBilling.current_period_end &&
      new Date(teamBilling.current_period_end) > new Date();

    if (isActiveStatus || isInGracePeriod) {
      billing = teamBilling;
      isTeam = true;
    }
  }

  // Fallback to personal billing if no active team billing
  if (!billing && personalBilling) {
    billing = personalBilling;
  }

  let tier = determineTier(billing, isTeam);
  const usageCycleEnd = getUsageCycleEnd(billing, tier);
  const paidPoolUsd =
    tier === "free" || !billing
      ? null
      : planPoolUsd(
          {
            planId: billing.plan_id,
            quantity: billing.plan_quantity,
            cycleEnd: billing.current_period_end ? new Date(billing.current_period_end) : null,
          },
          fetchedAt,
        );
  // A verified educational address lifts Free to Go at no charge (same rule as
  // deni-ai's loadTierInfo); paid and team plans take precedence.
  if (tier === "free" && (await hasEducationAccess(userId))) tier = "go";
  const hasVerifiedPaymentMethod =
    billing?.payment_method_fingerprint !== null &&
    billing?.payment_method_fingerprint !== undefined;

  return {
    billing,
    isTeam,
    tier,
    hasVerifiedPaymentMethod,
    usageCycleEnd,
    planPoolUsd: paidPoolUsd,
    fetchedAt,
  };
}

/**
 * Billing profile with a short TTL cache. Billing tier changes are rare, so
 * caching saves two queries per agent request on hot users. Plan changes take
 * effect within BILLING_CACHE_TTL_MS.
 */
export async function getDeniBillingProfile(userId: string): Promise<BillingProfile> {
  if (BILLING_CACHE_TTL_MS > 0) {
    const cached = billingProfileCache.get(userId);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.profile;
    }
  }

  const existing = billingProfileInFlight.get(userId);
  if (existing) return existing;

  const pending = fetchBillingProfile(userId).then((profile) => {
    if (BILLING_CACHE_TTL_MS > 0) {
      if (billingProfileCache.size >= BILLING_CACHE_MAX_ENTRIES) {
        billingProfileCache.clear();
      }
      billingProfileCache.set(userId, {
        profile,
        expiresAt: Date.now() + BILLING_CACHE_TTL_MS,
      });
    }
    return profile;
  });

  billingProfileInFlight.set(userId, pending);
  void pending.then(
    () => {
      if (billingProfileInFlight.get(userId) === pending) {
        billingProfileInFlight.delete(userId);
      }
    },
    () => {
      if (billingProfileInFlight.get(userId) === pending) {
        billingProfileInFlight.delete(userId);
      }
    },
  );

  return pending;
}

/**
 * Fetch Deni AI user's plan info, usage, and remaining quota
 */
export async function getDeniUsageInfo(userId: string): Promise<DeniUsageInfo> {
  const pool = getDeniPool();
  const [billingProfile, usageResult] = await Promise.all([
    getDeniBillingProfile(userId),
    pool.query<UsageQuotaRow>(
      `SELECT category, plan_tier, limit_amount, unit, used, period_start, period_end
       FROM usage_quota
       WHERE user_id = $1`,
      [userId],
    ),
  ]);
  const { billing, isTeam, tier, hasVerifiedPaymentMethod } = billingProfile;
  const now = new Date();
  // The pool resets with the plan's billing cycle (the UTC month without a paid plan).
  const period = usagePeriodAt(billingProfile.usageCycleEnd, now);
  const poolUsage = await getPoolUsage(userId, period);
  const poolLimit = getPoolUnits(
    tier,
    hasVerifiedPaymentMethod,
    poolUsage.signupFlagged,
    billingProfile.planPoolUsd,
  );

  // Determine Max Mode eligibility
  const maxModeEligible =
    billing?.plan_id?.startsWith("pro") === true && billing.status === "active";
  const maxModeEnabled = maxModeEligible && (billing?.max_mode_enabled ?? false);

  // Determine period end
  const periodEnd: string | null = period.end.toISOString();

  const defaultPeriodEnd = period.end.toISOString();
  const unit = USAGE_UNIT;
  const usage: DeniUsageInfo["usage"] = [];

  // Usage is not split by model class. Both entries report the one pool and its total
  // use; the "premium" entry is kept so older extension and CLI versions keep working.
  const quotaUsed = (category: ModelCategory) => {
    const row = usageResult.rows.find((r) => r.category === category);
    return row && !shouldResetUsageRow(row, now, tier, period) ? Number(row.used) : 0;
  };
  const totalUsed = quotaUsed("basic") + quotaUsed("premium") + poolUsage.run;
  for (const category of ["basic", "premium"] as const) {
    const quotaRow = usageResult.rows.find((r) => r.category === category);
    const current = quotaRow && !shouldResetUsageRow(quotaRow, now, tier, period);
    usage.push({
      category,
      unit,
      limit: poolLimit,
      used: totalUsed,
      remaining: Math.max(poolLimit - totalUsed, 0),
      periodStart: current ? new Date(quotaRow.period_start).toISOString() : now.toISOString(),
      periodEnd: current
        ? quotaRow.period_end
          ? new Date(quotaRow.period_end).toISOString()
          : null
        : defaultPeriodEnd,
    });
  }

  return {
    tier,
    hasVerifiedPaymentMethod,
    cardVerifiedAt: billing?.card_verified_at
      ? new Date(billing.card_verified_at).toISOString()
      : null,
    verifyUrl: getVerifyUrl(),
    upgradeUrl: getUpgradeUrl(),
    isTeam,
    planId: billing?.plan_id ?? null,
    status: billing?.status ?? null,
    periodEnd,
    maxModeEnabled,
    maxModeEligible,
    usage,
    pool: {
      limit: poolLimit,
      used: totalUsed,
      remaining: Math.max(poolLimit - totalUsed, 0),
      periodEnd: defaultPeriodEnd,
      products: splitPoolUsage(
        quotaUsed("basic") + quotaUsed("premium"),
        poolUsage.ledger,
        poolUsage.run,
      ),
    },
  };
}

export interface UsageReservation {
  id: string;
  amount: number;
  userId: string;
  category: ModelCategory;
  /** The `product_usage.period_start` key of the usage period the reservation was made in. */
  ledgerPeriodStart?: Date;
}

/** The billing data a reservation's usage period comes from (see `getDeniBillingProfile`). */
export interface UsagePeriodSource {
  usageCycleEnd?: Date | null;
  /** The paid plan's own pool in USD (planPoolUsd); without it the pool follows the tier. */
  planPoolUsd?: number | null;
  fetchedAt?: Date;
}

/** Reserve estimated usage units (weighted tokens), including concurrent first requests.
 * The quota update and receipt (flixa.usage_reservation, see schema/flixa.ts) are one
 * atomic PostgreSQL statement.
 */
export async function reserveUsageQuota(
  userId: string,
  category: ModelCategory,
  tier: UsageTier,
  hasVerifiedPaymentMethod = false,
  amount = 1,
  periodSource: UsagePeriodSource = {},
): Promise<{
  allowed: boolean;
  remaining: number;
  reserved: boolean;
  unit: UsageUnit;
  reservation?: UsageReservation;
}> {
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    throw new Error("Usage reservation must be a positive safe integer");
  }
  const now = new Date();
  const period = usagePeriodAt(periodSource.usageCycleEnd, now);
  const limit = await getCategoryLimit(
    userId,
    category,
    tier,
    hasVerifiedPaymentMethod,
    period,
    periodSource.planPoolUsd,
  );
  const unit = USAGE_UNIT;
  if (amount > limit) return { allowed: false, remaining: limit, reserved: false, unit };
  const id = crypto.randomUUID();
  // The row belongs to another usage period when it ended or when the billing cycle
  // moved (a plan was started or upgraded). The billing profile is cached, so a row
  // started after the profile was read was written with newer billing data and is kept.
  const reset = `(usage_quota.period_end IS NOT NULL AND usage_quota.period_end <= EXCLUDED.period_start)
    OR (usage_quota.period_end IS DISTINCT FROM EXCLUDED.period_end AND usage_quota.period_start <= $10)
    OR usage_quota.plan_tier IS DISTINCT FROM EXCLUDED.plan_tier
    OR usage_quota.unit IS DISTINCT FROM EXCLUDED.unit`;
  const result = await getDeniPool().query<{ used: string | number }>(
    `WITH reserved AS (
       INSERT INTO usage_quota
         (user_id, category, plan_tier, limit_amount, unit, used, period_start, period_end)
       VALUES ($1, $2, $3, $4, $5, $6::bigint, $7, $8)
       ON CONFLICT (user_id, category) DO UPDATE
       SET used = CASE WHEN ${reset} THEN EXCLUDED.used ELSE usage_quota.used + EXCLUDED.used END,
           period_start = CASE WHEN ${reset} THEN EXCLUDED.period_start ELSE usage_quota.period_start END,
           period_end = CASE WHEN ${reset} THEN EXCLUDED.period_end ELSE usage_quota.period_end END,
           plan_tier = EXCLUDED.plan_tier,
           limit_amount = EXCLUDED.limit_amount,
           unit = EXCLUDED.unit
       WHERE (CASE WHEN ${reset} THEN 0 ELSE usage_quota.used END) + EXCLUDED.used <= EXCLUDED.limit_amount
       RETURNING used, period_start
     ), receipt AS (
       INSERT INTO flixa.usage_reservation (id, user_id, category, plan_tier, period_start, amount)
       SELECT $9::uuid, $1::text, $2::text, $3::text, EXTRACT(EPOCH FROM period_start)::text, $6::bigint FROM reserved
       RETURNING id
     ) SELECT used FROM reserved, receipt`,
    [
      userId,
      category,
      tier,
      limit,
      unit,
      amount,
      now,
      period.end,
      id,
      periodSource.fetchedAt ?? now,
    ],
  );
  if (!result.rows.length) return { allowed: false, remaining: 0, reserved: false, unit };
  return {
    allowed: true,
    remaining: Math.max(0, limit - Number(result.rows[0].used)),
    reserved: true,
    unit,
    reservation: { id, amount, userId, category, ledgerPeriodStart: period.start },
  };
}

/** Exactly-once adjustment, even if cancellation and completion race or retry.
 * Older receipts cannot subtract from a newly reset billing period/tier.
 * On DB failure the reservation remains charged and available for retry/audit.
 */
export async function settleUsageQuota(
  reservation: UsageReservation,
  actualAmount: number,
): Promise<void> {
  if (!Number.isSafeInteger(actualAmount) || actualAmount < 0) {
    throw new Error("Actual usage must be a non-negative safe integer");
  }
  // The product_usage row (owned by Deni AI's schema) records Flixa's share of
  // the quota it shares with Deni AI chat, for the combined usage view. It is
  // written from the same deleted receipt, so it is counted exactly once.
  await getDeniPool().query(
    `WITH receipt AS (
       DELETE FROM flixa.usage_reservation WHERE id = $1::uuid
       RETURNING user_id, category, plan_tier, period_start, amount, created_at
     ), quota AS (
       UPDATE usage_quota q
       SET used = GREATEST(0, q.used - receipt.amount + $2::bigint)
       FROM receipt
       WHERE q.user_id = $3 AND q.category = $4
         AND q.user_id::text = receipt.user_id AND q.category::text = receipt.category
         AND q.plan_tier::text = receipt.plan_tier AND q.unit = 'units'
         AND EXTRACT(EPOCH FROM q.period_start)::text = receipt.period_start
       RETURNING q.user_id
     )
     INSERT INTO product_usage (user_id, product, metric, unit, period_start, used)
          SELECT receipt.user_id, 'flixa', receipt.category, 'units',
            COALESCE(
              $5::timestamptz,
              date_trunc('month', receipt.created_at AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
            ),
            $2::bigint
     FROM receipt
     WHERE $2::bigint > 0
     ON CONFLICT (user_id, product, metric, unit, period_start)
     DO UPDATE SET used = product_usage.used + EXCLUDED.used, updated_at = NOW()`,
    [
      reservation.id,
      actualAmount,
      reservation.userId,
      reservation.category,
      // The usage period the reservation was made in (the UTC month without one).
      reservation.ledgerPeriodStart ?? null,
    ],
  );
}
