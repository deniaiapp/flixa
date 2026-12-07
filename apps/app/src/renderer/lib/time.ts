import { commonMessages } from "../messages/common";
import { messagesFor } from "./i18n";

/** Short age for list rows: `now`, `5m`, `3h`, `2d`, then a date such as `Nov 3`. */
export function formatRelativeTime(timestamp: number, now: number = Date.now()): string {
  const t = messagesFor(commonMessages);
  const minutes = Math.floor(Math.max(0, now - timestamp) / 60_000);
  if (minutes < 1) {
    return t("ageNow");
  }
  if (minutes < 60) {
    return t("ageMinutes", { count: minutes });
  }
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return t("ageHours", { count: hours });
  }
  const days = Math.floor(hours / 24);
  if (days < 7) {
    return t("ageDays", { count: days });
  }
  return new Date(timestamp).toLocaleDateString(t.locale, { month: "short", day: "numeric" });
}

/** How long a run has been going: `8s`, `1m 05s`, `1h 02m`. */
export function formatElapsed(milliseconds: number): string {
  const t = messagesFor(commonMessages);
  const seconds = Math.floor(Math.max(0, milliseconds) / 1000);
  const two = (value: number) => String(value).padStart(2, "0");
  if (seconds < 60) {
    return t("elapsedSeconds", { seconds });
  }
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) {
    return t("elapsedMinutes", { minutes, seconds: two(seconds % 60) });
  }
  return t("elapsedHours", { hours: Math.floor(minutes / 60), minutes: two(minutes % 60) });
}
