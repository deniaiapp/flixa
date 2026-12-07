import type { AccountPlan, ModelOption, ModelPlan } from "../../shared/types";
import { modelsMessages } from "../messages/models";
import { messagesFor } from "./i18n";

/** Token counts in short form: `950`, `12.3K`, `128K`, `1.05M`. */
export function formatTokens(count: number): string {
  if (count < 1_000) {
    return String(Math.round(count));
  }
  const [value, unit] = count < 999_500 ? [count / 1_000, "K"] : [count / 1_000_000, "M"];
  const digits = value >= 100 ? 0 : value >= 10 ? 1 : 2;
  return `${Number(value.toFixed(digits))}${unit}`;
}

/** `$0.42`, `$12.30`, `$200`. */
export function formatUsd(amount: number): string {
  return `$${Number.isInteger(amount) ? amount : amount.toFixed(2)}`;
}

/** `Tier 3 · 4x`, or just `4x` when the provider sends no tier; null when there is neither. */
export function formatUsageTier(model: ModelOption | undefined): string | null {
  const t = messagesFor(modelsMessages);
  const multiplier = model?.usageMultiplier;
  if (model?.usageTier === undefined) {
    return multiplier !== undefined && multiplier !== 1 ? t("multiplier", { multiplier }) : null;
  }
  return multiplier === undefined
    ? t("tier", { tier: model.usageTier })
    : t("tierMultiplier", { tier: model.usageTier, multiplier });
}

/** The plans' names, which are the same in every language. */
export const PLAN_LABELS: Record<AccountPlan, string> = {
  free: "Free",
  go: "Go",
  plus: "Plus",
  pro: "Pro",
};

/** Whether an account on `plan` can use a model that needs `required` (Go adds no models). */
export function planIncludes(plan: AccountPlan, required: ModelPlan | undefined): boolean {
  if (!required || required === "free") {
    return true;
  }
  return required === "plus" ? plan === "plus" || plan === "pro" : plan === "pro";
}
