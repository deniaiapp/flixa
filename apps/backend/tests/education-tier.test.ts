import assert from "node:assert/strict";
import { before, mock, test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import type { Pool } from "pg";

// Billing profiles are cached per user, so every case uses its own user id.
process.env.FLIXA_BILLING_CACHE_TTL_MS = "0";

const database = await import("../utils/deni/db");
const getDeniPool = mock.fn(database.getDeniPool);
mock.module("../utils/deni/db", { exports: { ...database, getDeniPool } });
const { getDeniBillingProfile, planPoolUsd } = await import("../utils/deni/usage");
const { isEducationalEmail } = await import("../utils/deni/education");

const db = new PGlite();

before(async () => {
  // Mirrors the columns of deni-ai's user, billing, and member tables that Flixa reads.
  await db.exec(`
    CREATE TABLE "user" (
      id TEXT PRIMARY KEY, email TEXT NOT NULL,
      email_verified BOOLEAN NOT NULL DEFAULT false, is_anonymous BOOLEAN DEFAULT false
    );
    CREATE TABLE billing (
      user_id TEXT, organization_id TEXT, plan_id TEXT, plan_quantity INTEGER, status TEXT,
      current_period_end TIMESTAMPTZ, max_mode_enabled BOOLEAN DEFAULT false,
      payment_method_fingerprint TEXT, card_verified_at TIMESTAMPTZ
    );
    CREATE TABLE member (user_id TEXT, organization_id TEXT);
    INSERT INTO "user" (id, email, email_verified, is_anonymous) VALUES
      ('student', 'student@u-tokyo.ac.jp', true, false),
      ('unverified', 'student@mit.edu', false, false),
      ('guest', 'temp@mit.edu', true, true),
      ('regular', 'someone@outlook.com', true, false),
      ('paid', 'teacher@ox.ac.uk', true, false),
      ('max', 'max@outlook.com', true, false),
      ('max-top', 'max-top@outlook.com', true, false),
      ('max-edited', 'max-edited@outlook.com', true, false),
      ('max-removed', 'max-removed@outlook.com', true, false),
      ('pro', 'pro@outlook.com', true, false);
    INSERT INTO billing (user_id, plan_id, plan_quantity, status, current_period_end) VALUES
      ('paid', 'plus_monthly', NULL, 'active', now() + interval '10 days'),
      ('max', 'max_flex_monthly', 12, 'active', now() + interval '10 days'),
      ('max-top', 'max_flex_monthly', 30, 'active', now() + interval '10 days'),
      ('max-edited', 'max_flex_monthly', 5, 'active', now() + interval '10 days'),
      ('max-removed', 'max_monthly', NULL, 'active', now() + interval '10 days'),
      ('pro', 'pro_monthly', NULL, 'active', now() + interval '1 month');
  `);
  const pool = {
    query: (sql: string, params?: unknown[]) => db.query(sql, params),
  } as unknown as Pool;
  getDeniPool.mock.mockImplementation(() => pool);
});

test("a verified educational address gets Go for free", async () => {
  assert.equal((await getDeniBillingProfile("student")).tier, "go");
});

test("unverified, guest, and non-educational addresses stay Free", async () => {
  assert.equal((await getDeniBillingProfile("unverified")).tier, "free");
  assert.equal((await getDeniBillingProfile("guest")).tier, "free");
  assert.equal((await getDeniBillingProfile("regular")).tier, "free");
});

test("a paid plan takes precedence over education", async () => {
  assert.equal((await getDeniBillingProfile("paid")).tier, "plus");
});

test("the Max plan carries Pro limits and the pool of the amount paid", async () => {
  const max = await getDeniBillingProfile("max");
  assert.equal(max.tier, "pro");
  assert.equal(max.planPoolUsd, 200);
  const top = await getDeniBillingProfile("max-top");
  assert.equal(top.tier, "pro");
  assert.equal(top.planPoolUsd, 330);
});

test("Max at an amount it is not sold at and the removed Max plans stay Free", async () => {
  const edited = await getDeniBillingProfile("max-edited");
  assert.equal(edited.tier, "free");
  assert.equal(edited.planPoolUsd, null);
  assert.equal((await getDeniBillingProfile("max-removed")).tier, "free");
});

test("a billing period that started after the pool change has the current pool", async () => {
  assert.equal((await getDeniBillingProfile("pro")).planPoolUsd, 150);
});

test("Plus and Pro keep the old pool for a billing period that started before the change", () => {
  const now = new Date("2026-12-04T00:00:00Z");
  const pool = (planId: string, cycleEnd: string, quantity?: number) =>
    planPoolUsd({ planId, quantity, cycleEnd: new Date(cycleEnd) }, now);
  assert.equal(pool("plus_monthly", "2026-12-20T00:00:00Z"), 100);
  assert.equal(pool("plus_monthly", "2027-01-02T00:00:00Z"), 70);
  assert.equal(pool("pro_yearly", "2027-06-01T00:00:00Z"), 200);
  assert.equal(pool("pro_team_monthly", "2027-01-03T00:00:00Z"), 150);
  // A renewal the webhook has not recorded yet is stepped over.
  assert.equal(pool("pro_monthly", "2026-12-02T00:00:00Z"), 150);
  assert.equal(pool("go_monthly", "2026-12-20T00:00:00Z"), 30);
  assert.equal(pool("max_flex_monthly", "2026-12-20T00:00:00Z", 20), 280);
  assert.equal(pool("max_flex_monthly", "2026-12-20T00:00:00Z", 21), 285);
  assert.equal(pool("max_flex_monthly", "2026-12-20T00:00:00Z", 31), null);
});

test("educational domains match deni-ai's restricted allowlist", () => {
  assert.equal(isEducationalEmail("a@cs.stanford.edu"), true);
  assert.equal(isEducationalEmail("a@school.ed.jp"), true);
  assert.equal(isEducationalEmail("a@foo.edu.co"), false);
  assert.equal(isEducationalEmail("a@cmuk.edu.kg"), false);
  assert.equal(isEducationalEmail("a@edu"), false);
});
