/**
 * Refund due on the orders index (QA admin-ux): an unresolved
 * `unapplied` payment row (0059) must be findable from the list, not
 * only from the order page. Real migrations over better-sqlite3.
 */
import type Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/d1";
import { beforeEach, describe, expect, it } from "vitest";
import { d1Shim, migratedDatabase } from "$lib/server/testing/sqlite-d1";
import {
  countOrderViews,
  countOrders,
  listOrderRows,
  parseOrderListQuery,
} from "./admin-orders";

let sqlite: Database.Database;
let db: ReturnType<typeof drizzle>;
const NOW = "2026-12-20T03:00:00.000Z";

function seedOrder(id: string, status: string, financial: string) {
  sqlite
    .prepare(
      `INSERT INTO shop_orders (id, order_number, email, status, financial_status, channel,
         subtotal_satang, shipping_satang, total_satang, tax_mode, created_at, updated_at)
       VALUES (?, ?, 'buyer@example.com', ?, ?, 'online_store', 90000, 5000, 95000, 'inclusive', ?, ?)`,
    )
    .run(id, `KHP-${id}`, status, financial, NOW, NOW);
}

function seedTx(
  id: string,
  orderId: string,
  status: string,
  amount: number,
  resolvedAt: string | null = null,
) {
  sqlite
    .prepare(
      `INSERT INTO shop_payment_transactions (id, order_id, kind, provider, status, amount_satang,
         currency, created_at, updated_at, resolved_at)
       VALUES (?, ?, 'charge', 'beam', ?, ?, 'THB', ?, ?, ?)`,
    )
    .run(id, orderId, status, amount, NOW, NOW, resolvedAt);
}

beforeEach(() => {
  sqlite = migratedDatabase();
  db = drizzle(d1Shim(sqlite));
  // Cancelled, then a capture landed: refund due.
  seedOrder("o_due", "cancelled", "cancelled");
  seedTx("t_due", "o_due", "unapplied", 210230);
  // Cancelled and the unapplied money already refunded: nothing due.
  seedOrder("o_resolved", "cancelled", "cancelled");
  seedTx("t_res", "o_resolved", "unapplied", 5000, NOW);
  // An ordinary cancelled order and an ordinary paid one.
  seedOrder("o_cancel", "cancelled", "cancelled");
  seedOrder("o_paid", "paid", "paid");
  seedTx("t_paid", "o_paid", "succeeded", 95000);
});

describe("orders index: refund due", () => {
  it("has a refund_due view listing only orders with open unapplied money", async () => {
    const q = parseOrderListQuery(new URLSearchParams("view=refund_due"));
    expect(q.view).toBe("refund_due");
    const rows = await listOrderRows(db, q, { limit: 50, offset: 0 });
    expect(rows.map((r) => r.id)).toEqual(["o_due"]);
    expect(await countOrders(db, q)).toBe(1);
  });

  it("counts the refund_due tab", async () => {
    const counts = await countOrderViews(db);
    expect(counts.refund_due).toBe(1);
    expect(counts.all).toBe(4);
  });

  it("carries the amount due on each row so the list can badge it", async () => {
    const rows = await listOrderRows(
      db,
      parseOrderListQuery(new URLSearchParams()),
      {
        limit: 50,
        offset: 0,
      },
    );
    const due = Object.fromEntries(rows.map((r) => [r.id, r.refundDueSatang]));
    expect(due).toEqual({
      o_due: 210230,
      o_resolved: 0,
      o_cancel: 0,
      o_paid: 0,
    });
  });
});
