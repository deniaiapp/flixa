import { describe, expect, it } from "vitest";
import { formatRelativeTime } from "./time";

const NOW = Date.UTC(2026, 10, 25, 12, 0, 0);
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

describe("formatRelativeTime", () => {
  it("uses the largest unit that fits", () => {
    expect(formatRelativeTime(NOW - 20_000, NOW)).toBe("now");
    expect(formatRelativeTime(NOW - 5 * MINUTE, NOW)).toBe("5m");
    expect(formatRelativeTime(NOW - 59 * MINUTE, NOW)).toBe("59m");
    expect(formatRelativeTime(NOW - 3 * HOUR, NOW)).toBe("3h");
    expect(formatRelativeTime(NOW - 6 * DAY, NOW)).toBe("6d");
  });

  it("treats a timestamp in the future as now", () => {
    expect(formatRelativeTime(NOW + HOUR, NOW)).toBe("now");
  });

  it("switches to a date after a week", () => {
    const label = formatRelativeTime(NOW - 30 * DAY, NOW);
    expect(label).not.toMatch(/^\d+[mhd]$/);
    expect(label).toMatch(/\d/);
  });
});
