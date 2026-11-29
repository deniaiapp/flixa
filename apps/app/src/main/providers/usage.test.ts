import { describe, expect, it } from "vitest";
import { claudePlanUsage, claudeUsage, codexUsage, currentUsage, mergeUsage } from "./usage";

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

describe("claudePlanUsage", () => {
  /** Claude Code's usage answer for a plan with a weekly limit for Fable. */
  const answer = {
    subscription_type: "max",
    rate_limits_available: true,
    rate_limits: {
      five_hour: { utilization: 48, resets_at: "2026-11-28T20:10:00.603473+00:00" },
      seven_day: { utilization: 54, resets_at: "2026-12-01T11:00:00.603491+00:00" },
      seven_day_opus: null,
      model_scoped: [
        { display_name: "Fable", utilization: 90, resets_at: "2026-12-01T11:00:00.603631+00:00" },
        { display_name: "", utilization: 10, resets_at: null },
        { display_name: "Unmetered", utilization: null, resets_at: null },
      ],
    },
  };

  it("reads the plan's windows and the weekly limit of a model that has its own", () => {
    expect(claudePlanUsage(answer, 1)).toEqual({
      plan: "max",
      windows: [
        { minutes: FIVE_HOURS, usedPercent: 48, resetsAt: "2026-11-28T20:10:00.603Z" },
        { minutes: SEVEN_DAYS, usedPercent: 54, resetsAt: "2026-12-01T11:00:00.603Z" },
        {
          minutes: SEVEN_DAYS,
          label: "Fable",
          usedPercent: 90,
          resetsAt: "2026-12-01T11:00:00.603Z",
        },
      ],
      readAt: 1,
    });
  });

  it("is null without plan limits", () => {
    expect(claudePlanUsage({ rate_limits_available: false, rate_limits: null })).toBeNull();
    expect(claudePlanUsage({ rate_limits: { five_hour: null, model_scoped: [] } })).toBeNull();
    expect(claudePlanUsage(null)).toBeNull();
  });

  it("keeps a model's limit when a reply's event names only the plan's windows", () => {
    const event = claudeUsage(
      { rateLimitType: "seven_day", utilization: 0.6, resetsAt: 1_796_122_800 },
      2,
    );
    expect(mergeUsage(claudePlanUsage(answer, 1), event)?.windows).toMatchObject([
      { minutes: FIVE_HOURS, usedPercent: 48 },
      { minutes: SEVEN_DAYS, usedPercent: 60 },
      { minutes: SEVEN_DAYS, label: "Fable", usedPercent: 90 },
    ]);
    // A later answer replaces the model's limit, and only that one.
    const later = claudePlanUsage(
      { rate_limits: { model_scoped: [{ display_name: "Fable", utilization: 95 }] } },
      3,
    );
    expect(mergeUsage(mergeUsage(claudePlanUsage(answer, 1), event), later)?.windows).toMatchObject(
      [
        { minutes: FIVE_HOURS, usedPercent: 48 },
        { minutes: SEVEN_DAYS, usedPercent: 60 },
        { minutes: SEVEN_DAYS, label: "Fable", usedPercent: 95 },
      ],
    );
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
