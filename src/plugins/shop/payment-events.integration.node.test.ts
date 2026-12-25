/**
 * Gateway event log (0059): PII-free payloads, bounded fields, retention,
 * and "never fails the money path".
 */
import Database from "better-sqlite3";
import { beforeEach, describe, expect, it } from "vitest";
import { d1Shim, migratedDatabase } from "$lib/server/testing/sqlite-d1";
import {
  PAYMENT_EVENT_RETENTION_DAYS,
  logPaymentEvent,
  prunePaymentEvents,
  sanitizeBeamPayload,
  sanitizeStripePayload,
} from "./payment-events";

let sqlite: Database.Database;
let d1: D1Database;
beforeEach(() => {
  sqlite = migratedDatabase();
  d1 = d1Shim(sqlite);
});

const rows = () =>
  sqlite
    .prepare(
      `SELECT order_id, outcome, detail, payload, created_at FROM shop_payment_events ORDER BY created_at`,
    )
    .all() as Array<{
    order_id: string | null;
    outcome: string;
    detail: string | null;
    payload: string | null;
    created_at: string;
  }>;

describe("sanitize", () => {
  it("keeps payment fields and drops everything else (names, emails, cards, descriptions)", () => {
    const out = sanitizeBeamPayload({
      chargeId: "ch_1",
      referenceId: "KP-1",
      status: "SUCCEEDED",
      amount: 100,
      currency: "THB",
      paymentMethod: {
        paymentMethodType: "CARD",
        card: { last4: "4242", holderName: "Somchai" },
      },
      customer: { email: "a@example.com", phone: "+66811111111" },
      order: {
        netAmount: 100,
        description: "secret gift note",
        referenceId: "KP-1",
      },
      description: "free text",
    });
    expect(out).toEqual({
      chargeId: "ch_1",
      referenceId: "KP-1",
      status: "SUCCEEDED",
      amount: 100,
      currency: "THB",
      paymentMethod: { paymentMethodType: "CARD" },
      order: { netAmount: 100, referenceId: "KP-1" },
    });
    const s = sanitizeStripePayload({
      id: "evt_1",
      type: "checkout.session.completed",
      data: {
        object: {
          id: "cs_1",
          payment_intent: "pi_1",
          amount_total: 100,
          customer_details: { email: "a@example.com", name: "X" },
        },
      },
    });
    expect(JSON.stringify(s)).not.toContain("a@example.com");
    expect(s).toMatchObject({ object: { id: "cs_1", payment_intent: "pi_1" } });
    expect(sanitizeBeamPayload(null)).toEqual({});
  });
});

describe("logPaymentEvent", () => {
  it("writes a bounded row; an unknown order id is stored as NULL, not an FK failure", async () => {
    await logPaymentEvent(d1, {
      provider: "beam",
      source: "webhook",
      outcome: "unmatched",
      orderId: "does-not-exist",
      detail: "x".repeat(5000),
      payload: { chargeId: "ch" },
    });
    const [r] = rows();
    expect(r.order_id).toBeNull();
    expect(r.detail).toHaveLength(1000);
    expect(r.payload).toBe('{"chargeId":"ch"}');
  });

  it("drops an oversize payload instead of failing", async () => {
    await logPaymentEvent(d1, {
      provider: "beam",
      source: "webhook",
      outcome: "ignored",
      payload: { blob: "y".repeat(70000) },
    });
    expect(rows()[0].payload).toBeNull();
  });

  it("never throws, even when the table write fails", async () => {
    sqlite.exec("DROP TABLE shop_payment_events");
    await expect(
      logPaymentEvent(d1, {
        provider: "beam",
        source: "poll",
        outcome: "error",
      }),
    ).resolves.toBeUndefined();
  });
});

describe("retention", () => {
  it(`deletes events older than ${PAYMENT_EVENT_RETENTION_DAYS} days and keeps newer ones`, async () => {
    const now = new Date("2026-12-25T00:00:00.000Z");
    const day = 86_400_000;
    for (const age of [181, 179, 1]) {
      await logPaymentEvent(
        d1,
        {
          provider: "beam",
          source: "cron",
          outcome: "ignored",
          detail: `age ${age}`,
        },
        new Date(now.getTime() - age * day),
      );
    }
    expect(await prunePaymentEvents(d1, now)).toBe(1);
    expect(rows().map((r) => r.detail)).toEqual(["age 179", "age 1"]);
  });
});
