import type Database from "better-sqlite3";
import { beforeEach, describe, expect, it } from "vitest";
import { d1Shim, migratedDatabase } from "$lib/server/testing/sqlite-d1";
import { OrderService } from "./order-service";
import { ShopValidationError } from "./service";

/**
 * Refund ledger integrity under concurrency. recordRefund's balance
 * check and insert are one statement, so overlapping refunds can never
 * book more than the order total, and the admin action and the
 * provider's refund webhook can never both book the same provider
 * refund.
 */
const NOW = "2026-08-12T10:00:00.000Z";
let sqlite: Database.Database;
let svc: OrderService;

beforeEach(() => {
  sqlite = migratedDatabase();
  svc = new OrderService(d1Shim(sqlite));
});

function seedPaidOrder(id: string, totalSatang: number) {
  sqlite
    .prepare(
      `INSERT INTO shop_orders
         (id, order_number, email, status, financial_status, provider_name,
          provider_charge_id, subtotal_satang, total_satang, paid_at,
          created_at, updated_at)
       VALUES (?, ?, 'buyer@example.com', 'paid', 'paid', 'beam', 'ch_1',
               ?, ?, ?, ?, ?)`,
    )
    .run(id, `KP-${id}`, totalSatang, totalSatang, NOW, NOW, NOW);
}

function ledger(orderId: string) {
  return sqlite
    .prepare(
      `SELECT amount_satang, idempotency_key, provider_refund_id
         FROM shop_order_adjustments WHERE order_id = ? ORDER BY created_at`,
    )
    .all(orderId) as Array<{
    amount_satang: number;
    idempotency_key: string | null;
    provider_refund_id: string | null;
  }>;
}

const refundedSum = (orderId: string) =>
  ledger(orderId).reduce((s, r) => s + Math.abs(r.amount_satang), 0);

describe("recordRefund under concurrency", () => {
  it("overlapping refunds never book more than the order total", async () => {
    seedPaidOrder("o1", 10000);
    const results = await Promise.allSettled(
      [1, 2, 3].map((i) =>
        svc.recordRefund({
          orderId: "o1",
          amountSatang: 6000,
          kind: "refund_partial",
          idempotencyKey: `k${i}`,
        }),
      ),
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    for (const r of results.filter((r) => r.status === "rejected")) {
      expect((r as PromiseRejectedResult).reason).toBeInstanceOf(
        ShopValidationError,
      );
    }
    expect(refundedSum("o1")).toBe(6000);
  });

  it("many small overlapping refunds stop exactly at the total", async () => {
    seedPaidOrder("o1", 10000);
    await Promise.allSettled(
      Array.from({ length: 8 }, (_, i) =>
        svc.recordRefund({
          orderId: "o1",
          amountSatang: 3000,
          kind: "refund_partial",
          idempotencyKey: `k${i}`,
        }),
      ),
    );
    expect(refundedSum("o1")).toBe(9000);
  });

  it("a provider refund booked by the webhook is a replay for the admin action", async () => {
    seedPaidOrder("o1", 25000);
    // The provider's refund webhook lands first…
    await svc.recordRefund({
      orderId: "o1",
      amountSatang: 10000,
      kind: "refund_partial",
      idempotencyKey: "beam:refund:rf_1",
      providerRefundId: "rf_1",
    });
    // …then the admin action records the same provider refund under
    // its form nonce.
    const second = await svc.recordRefund({
      orderId: "o1",
      amountSatang: 10000,
      kind: "refund_partial",
      idempotencyKey: "nonce-1",
      providerRefundId: "rf_1",
    });
    expect(second.replayed).toBe(true);
    expect(ledger("o1")).toHaveLength(1);
    expect(refundedSum("o1")).toBe(10000);
  });

  it("the same provider refund booked concurrently lands once", async () => {
    seedPaidOrder("o1", 25000);
    const results = await Promise.all([
      svc.recordRefund({
        orderId: "o1",
        amountSatang: 10000,
        kind: "refund_partial",
        idempotencyKey: "beam:refund:rf_1",
        providerRefundId: "rf_1",
      }),
      svc.recordRefund({
        orderId: "o1",
        amountSatang: 10000,
        kind: "refund_partial",
        idempotencyKey: "nonce-1",
        providerRefundId: "rf_1",
      }),
    ]);
    expect(results.filter((r) => r.replayed)).toHaveLength(1);
    expect(ledger("o1")).toHaveLength(1);
  });

  it("distinct provider refunds still both book", async () => {
    seedPaidOrder("o1", 25000);
    await svc.recordRefund({
      orderId: "o1",
      amountSatang: 5000,
      kind: "refund_partial",
      idempotencyKey: "beam:refund:rf_1",
      providerRefundId: "rf_1",
    });
    await svc.recordRefund({
      orderId: "o1",
      amountSatang: 5000,
      kind: "refund_partial",
      idempotencyKey: "beam:refund:rf_2",
      providerRefundId: "rf_2",
    });
    expect(refundedSum("o1")).toBe(10000);
    const row = sqlite
      .prepare(`SELECT financial_status FROM shop_orders WHERE id = 'o1'`)
      .get() as { financial_status: string };
    expect(row.financial_status).toBe("partially_refunded");
  });

  it("a full refund still flips the order to refunded", async () => {
    seedPaidOrder("o1", 25000);
    const r = await svc.recordRefund({
      orderId: "o1",
      amountSatang: 25000,
      kind: "refund_full",
      idempotencyKey: "k1",
    });
    expect(r.financialStatus).toBe("refunded");
  });
});
