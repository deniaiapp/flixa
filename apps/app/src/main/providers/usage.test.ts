import { describe, expect, it } from "vitest";
import { claudeUsage, codexUsage, currentUsage, mergeUsage } from "./usage";

const FIVE_HOURS = 300;
const SEVEN_DAYS = 10_080;

describe("claudeUsage", () => {
  it("reads both windows of a rate limit event", () => {
    const usage = claudeUsage(
      {
        status: "allowed",
        resetsAt: 1_795_896_600,
        rateLimitType: "five_hour",
        unifiedWindows: {
          seven_day: { utilization: 0.51, resetsAt: 1_796_122_800, status: "allowed" },
          five_hour: { utilization: 0.23, resetsAt: 1_795_896_600, status: "allowed" },
        },
      },
      1,
    );
    expect(usage).toEqual({
      windows: [
        { minutes: FIVE_HOURS, usedPercent: 23, resetsAt: "2026-11-28T20:10:00.000Z" },
        { minutes: SEVEN_DAYS, usedPercent: 51, resetsAt: "2026-12-01T11:00:00.000Z" },
      ],
      readAt: 1,
    });
  });

  it("reads the one window an event names when it lists none", () => {
    const usage = claudeUsage({ rateLimitType: "seven_day", utilization: 0.9, resetsAt: 100 }, 1);
    expect(usage?.windows).toEqual([
      { minutes: SEVEN_DAYS, usedPercent: 90, resetsAt: "1970-01-01T00:01:40.000Z" },
    ]);
  });

  it("is null for an event without usage", () => {
    expect(claudeUsage({ status: "allowed" })).toBeNull();
    expect(claudeUsage({ rateLimitType: "overage", utilization: 0.5 })).toBeNull();
    expect(claudeUsage(undefined)).toBeNull();
  });
});

describe("codexUsage", () => {
  it("reads the plan and both windows of a snapshot", () => {
    const usage = codexUsage(
      {
        planType: "plus",
        primary: { usedPercent: 12.5, windowDurationMins: FIVE_HOURS, resetsAt: 100 },
        secondary: { usedPercent: 140, windowDurationMins: SEVEN_DAYS, resetsAt: null },
      },
      1,
    );
    expect(usage).toEqual({
      plan: "plus",
      windows: [
        { minutes: FIVE_HOURS, usedPercent: 12.5, resetsAt: "1970-01-01T00:01:40.000Z" },
        { minutes: SEVEN_DAYS, usedPercent: 100, resetsAt: null },
      ],
      readAt: 1,
    });
  });

  it("is null for an account without plan limits", () => {
    expect(codexUsage({ primary: null, secondary: null, planType: null })).toBeNull();
  });
});

describe("mergeUsage", () => {
  it("keeps what a newer, sparser report leaves out", () => {
    const known = codexUsage(
      {
        planType: "plus",
        primary: { usedPercent: 10, windowDurationMins: FIVE_HOURS, resetsAt: 100 },
        secondary: { usedPercent: 40, windowDurationMins: SEVEN_DAYS, resetsAt: 200 },
      },
      1,
    );
    const next = codexUsage(
      { primary: { usedPercent: 15, windowDurationMins: FIVE_HOURS, resetsAt: 100 } },
      2,
    );
    expect(mergeUsage(known, next)).toMatchObject({
      plan: "plus",
      windows: [
        { minutes: FIVE_HOURS, usedPercent: 15 },
        { minutes: SEVEN_DAYS, usedPercent: 40 },
      ],
      readAt: 2,
    });
    expect(mergeUsage(known, null)).toBe(known);
  });
});

describe("currentUsage", () => {
  it("empties a window that has reset since it was read", () => {
    const usage = codexUsage({
      primary: { usedPercent: 80, windowDurationMins: FIVE_HOURS, resetsAt: 100 },
      secondary: { usedPercent: 40, windowDurationMins: SEVEN_DAYS, resetsAt: 500 },
    });
    expect(currentUsage(usage, 200_000)?.windows).toEqual([
      { minutes: FIVE_HOURS, usedPercent: 0, resetsAt: null },
      { minutes: SEVEN_DAYS, usedPercent: 40, resetsAt: "1970-01-01T00:08:20.000Z" },
    ]);
  });
});
