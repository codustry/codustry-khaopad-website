import { beforeEach, describe, expect, it } from "vitest";
import type Database from "better-sqlite3";
import { d1Shim, migratedDatabase } from "$lib/server/testing/sqlite-d1";
import { emptyConsent } from "$lib/consent";
import {
  consentEventsToCsv,
  consentRecordFor,
  consentSettings,
  deriveAction,
  getMarketingConsent,
  hashEmail,
  listConsentEvents,
  pruneConsentEvents,
  recordConsentEvent,
  setMarketingConsent,
  subjectKeyFor,
} from "./index";
import {
  eraseDataSubject,
  exportDataSubject,
  resolveDataSubject,
} from "./data-subject";
import {
  buildOrderConsent,
  parseOrderConsent,
  recordCheckoutConsent,
} from "./order";

/**
 * PDPA consent v2 against REAL SQLite with the REAL migrations (0054
 * creates consent_events / customer_marketing_consent and adds
 * shop_orders.marketing_consent_json).
 */
let sqlite: Database.Database;
let db: D1Database;

beforeEach(() => {
  sqlite = migratedDatabase();
  db = d1Shim(sqlite);
});

const DAY = 86_400_000;

function rows(): Array<Record<string, unknown>> {
  return sqlite
    .prepare("SELECT * FROM consent_events ORDER BY created_at")
    .all() as Array<Record<string, unknown>>;
}

describe("consent log", () => {
  it("records who, what, version, source and ip hash, never the email", async () => {
    await recordConsentEvent(db, {
      anonId: "anon_abcdefgh",
      purposes: { analytics: true, marketing: false, personalisation: true },
      policyVersion: "2",
      source: "banner",
      ipHash: "iphash0123456789",
    });
    const [r] = rows();
    expect(r).toMatchObject({
      subject_key: "anon:anon_abcdefgh",
      analytics: 1,
      marketing: 0,
      personalisation: 1,
      channel_email: null,
      action: "partial",
      policy_version: "2",
      source: "banner",
      ip_hash: "iphash0123456789",
    });
    expect(JSON.stringify(r)).not.toContain("@");
  });

  it("derives granted / withdrawn / partial from the covered values only", () => {
    expect(deriveAction([true, null, true])).toBe("granted");
    expect(deriveAction([false, false, null])).toBe("withdrawn");
    expect(deriveAction([true, false])).toBe("partial");
    expect(deriveAction([])).toBe("withdrawn");
  });

  it("keys subjects user > email > anon", () => {
    expect(subjectKeyFor({ userId: "u1", emailHash: "h", anonId: "a" })).toBe(
      "user:u1",
    );
    expect(subjectKeyFor({ emailHash: "h", anonId: "a" })).toBe("email:h");
    expect(subjectKeyFor({ anonId: "a" })).toBe("anon:a");
  });

  it("filters by email (hashed), source and action", async () => {
    await setMarketingConsent(db, {
      email: "Buyer@Example.com",
      channels: { email: true },
      policyVersion: "1",
      source: "checkout",
    });
    await recordConsentEvent(db, {
      anonId: "anon_zzzzzzzz",
      purposes: { analytics: false, marketing: false, personalisation: false },
      policyVersion: "1",
      source: "banner",
    });
    const byEmail = await listConsentEvents(
      db,
      { subject: "buyer@example.com" },
      { limit: 10 },
    );
    expect(byEmail).toHaveLength(1);
    expect(byEmail[0].emailHash).toBe(await hashEmail("buyer@example.com"));
    expect(
      await listConsentEvents(db, { source: "banner" }, { limit: 10 }),
    ).toHaveLength(1);
    expect(
      await listConsentEvents(db, { action: "withdrawn" }, { limit: 10 }),
    ).toHaveLength(1);
    // Unknown filter values are ignored rather than matching nothing.
    expect(
      await listConsentEvents(db, { source: "nope" }, { limit: 10 }),
    ).toHaveLength(2);
  });

  it("exports CSV with formula injection neutralised", () => {
    const csv = consentEventsToCsv([
      {
        id: "x",
        subjectKey: "anon:=cmd",
        userId: null,
        anonId: "=cmd",
        emailHash: null,
        analytics: true,
        marketing: false,
        personalisation: null,
        channelEmail: null,
        channelLine: null,
        channelSms: null,
        action: "partial",
        policyVersion: "1",
        source: "banner",
        ipHash: null,
        createdAt: "2026-12-01T00:00:00.000Z",
      },
    ]);
    const [header, line] = csv.trim().split("\r\n");
    expect(header.split(",")[0]).toBe("created_at");
    expect(line).toContain("'=cmd");
    expect(line).toContain(",1,0,,");
  });
});

describe("marketing channels", () => {
  it("defaults to opted out and changes only the channels passed", async () => {
    expect(await getMarketingConsent(db, "a@b.co")).toBeNull();
    await setMarketingConsent(db, {
      email: "a@b.co",
      channels: { email: true, line: true },
      policyVersion: "1",
      source: "account",
      userId: "u1",
    });
    await setMarketingConsent(db, {
      email: "A@B.co",
      channels: { line: false },
      policyVersion: "1",
      source: "account",
    });
    const state = await getMarketingConsent(db, "a@b.co");
    expect(state).toMatchObject({ email: true, line: false, sms: false });
    // A guest write did not erase the known account link.
    const row = sqlite
      .prepare("SELECT user_id FROM customer_marketing_consent")
      .get() as { user_id: string };
    expect(row.user_id).toBe("u1");
    // Each change is its own log row, covering only what changed.
    const log = rows();
    expect(log).toHaveLength(2);
    expect(log[1]).toMatchObject({
      channel_line: 0,
      channel_email: null,
      action: "withdrawn",
      subject_key: `email:${await hashEmail("a@b.co")}`,
    });
  });
});

describe("retention", () => {
  it("prunes old rows but keeps each identified subject's latest", async () => {
    const now = new Date("2026-12-25T00:00:00Z");
    const old = (days: number) => new Date(now.getTime() - days * DAY);
    const base = { policyVersion: "1", source: "banner" as const };
    // Identified subject: two old rows → the newer one survives.
    await recordConsentEvent(db, {
      ...base,
      userId: "u1",
      purposes: { analytics: true },
      now: old(800),
    });
    await recordConsentEvent(db, {
      ...base,
      userId: "u1",
      purposes: { analytics: false },
      now: old(500),
    });
    // Anonymous: old rows go entirely, recent ones stay.
    await recordConsentEvent(db, {
      ...base,
      anonId: "anon_old00000",
      purposes: { analytics: true },
      now: old(500),
    });
    await recordConsentEvent(db, {
      ...base,
      anonId: "anon_new00000",
      purposes: { analytics: true },
      now: old(10),
    });
    const deleted = await pruneConsentEvents(db, 365, now);
    expect(deleted).toBe(2);
    const left = rows().map((r) => String(r.subject_key));
    expect(left.sort()).toEqual(["anon:anon_new00000", "user:u1"]);
    const userRow = sqlite
      .prepare("SELECT analytics FROM consent_events WHERE user_id = 'u1'")
      .get() as { analytics: number };
    expect(userRow.analytics).toBe(0);
  });

  it("never prunes below the 30-day floor", async () => {
    const now = new Date("2026-12-25T00:00:00Z");
    await recordConsentEvent(db, {
      anonId: "anon_recent00",
      purposes: { analytics: true },
      policyVersion: "1",
      source: "banner",
      now: new Date(now.getTime() - 5 * DAY),
    });
    expect(await pruneConsentEvents(db, 1, now)).toBe(0);
  });

  it("clamps settings to safe values", () => {
    expect(consentSettings({})).toEqual({
      policyVersion: "1",
      retentionDays: 1095,
    });
    expect(
      consentSettings({ consentPolicyVersion: "v2", consentRetentionDays: 5 }),
    ).toEqual({ policyVersion: "v2", retentionDays: 30 });
  });
});

describe("checkout consent", () => {
  function insertOrder(id: string, email: string) {
    sqlite
      .prepare(
        `INSERT INTO shop_orders (id, order_number, email, subtotal_satang, total_satang, created_at, updated_at)
         VALUES (?, ?, ?, 1000, 1000, '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')`,
      )
      .run(id, `KHP-${id}`, email);
  }

  it("unticked: snapshot on the order, no customer consent, no log row", async () => {
    insertOrder("o1", "guest@example.com");
    const cookie = consentRecordFor(
      { analytics: true, marketing: true, personalisation: false },
      "1",
      null,
    );
    await recordCheckoutConsent(db, {
      orderId: "o1",
      email: "guest@example.com",
      userId: null,
      snapshot: buildOrderConsent(cookie, false, "1"),
    });
    const { marketing_consent_json } = sqlite
      .prepare("SELECT marketing_consent_json FROM shop_orders WHERE id = 'o1'")
      .get() as { marketing_consent_json: string };
    const snap = parseOrderConsent(marketing_consent_json);
    expect(snap?.purposes).toEqual({
      analytics: true,
      marketing: true,
      personalisation: false,
    });
    expect(snap?.channels).toEqual({ email: false, line: false, sms: false });
    expect(await getMarketingConsent(db, "guest@example.com")).toBeNull();
    expect(rows()).toHaveLength(0);
  });

  it("ticked: email channel only, logged with source checkout", async () => {
    insertOrder("o2", "fan@example.com");
    await recordCheckoutConsent(db, {
      orderId: "o2",
      email: "fan@example.com",
      userId: null,
      snapshot: buildOrderConsent(emptyConsent(), true, "1"),
    });
    expect(await getMarketingConsent(db, "fan@example.com")).toMatchObject({
      email: true,
      line: false,
      sms: false,
    });
    expect(rows()[0]).toMatchObject({ source: "checkout", channel_email: 1 });
  });

  it("an undecided cookie snapshots as no purposes granted", () => {
    const snap = buildOrderConsent(
      { ...emptyConsent(), analytics: true },
      false,
      "1",
    );
    expect(snap.purposes.analytics).toBe(false);
  });

  it("reads malformed snapshots as no consent", () => {
    expect(parseOrderConsent("{oops")).toBeNull();
    expect(parseOrderConsent(null)).toBeNull();
    expect(
      parseOrderConsent(JSON.stringify({ purposes: { marketing: "yes" } }))
        ?.purposes.marketing,
    ).toBe(false);
  });
});

describe("data-subject requests", () => {
  beforeEach(() => {
    sqlite
      .prepare(
        `INSERT INTO users (id, name, email, email_verified, role, created_at, updated_at)
         VALUES ('u9', 'Nok', 'nok@example.com', 1, 'customer', '2026-01-01', '2026-01-01')`,
      )
      .run();
    sqlite
      .prepare(
        `INSERT INTO customer_addresses (id, user_id, name, line1, city, postal_code, country_code, created_at, updated_at)
         VALUES ('a1', 'u9', 'Nok', '1 Road', 'Bangkok', '10110', 'TH', '2026-01-01', '2026-01-01')`,
      )
      .run();
    sqlite
      .prepare(
        `INSERT INTO shop_orders (id, order_number, email, subtotal_satang, total_satang, created_at, updated_at)
         VALUES ('o9', 'KHP-9', 'nok@example.com', 1, 1, '2026-01-01', '2026-01-01')`,
      )
      .run();
  });

  it("exports every section for an email, case-insensitively", async () => {
    await setMarketingConsent(db, {
      email: "nok@example.com",
      userId: "u9",
      channels: { sms: true },
      policyVersion: "1",
      source: "account",
    });
    const subject = await resolveDataSubject(db, " NOK@example.com ");
    expect(subject?.userId).toBe("u9");
    const out = await exportDataSubject(db, subject!);
    expect(Object.keys(out.sections)).toEqual(
      expect.arrayContaining(["consent", "account", "newsletter", "orders"]),
    );
    expect(out.errors).toEqual({});
    const consent = out.sections.consent as { events: unknown[] };
    expect(consent.events).toHaveLength(1);
    expect((out.sections.orders as unknown[]).length).toBe(1);
  });

  it("erases consent and addresses, keeps orders and says so", async () => {
    await setMarketingConsent(db, {
      email: "nok@example.com",
      userId: "u9",
      channels: { email: true },
      policyVersion: "1",
      source: "account",
    });
    const subject = await resolveDataSubject(db, "nok@example.com");
    const { results, errors } = await eraseDataSubject(db, subject!);
    expect(errors).toEqual({});
    expect(results.consent.erased).toBe(2); // marketing row + log row
    expect(results.account.erased).toBe(1);
    expect(results.orders.retained).toMatch(/accounting/);
    expect(await getMarketingConsent(db, "nok@example.com")).toBeNull();
    expect(rows()).toHaveLength(0);
    const orders = sqlite
      .prepare("SELECT COUNT(*) AS n FROM shop_orders")
      .get() as {
      n: number;
    };
    expect(orders.n).toBe(1);
  });

  it("rejects input that is not an email", async () => {
    expect(await resolveDataSubject(db, "not-an-email")).toBeNull();
  });
});
