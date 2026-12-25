/**
 * Payment transactions ledger (0058) against REAL SQLite with the REAL
 * migrations.
 *
 * What must hold:
 *   - markPaid stays the decision-maker; the ledger is written in the
 *     SAME batch as the order flip, so a failure in either rolls back
 *     both and a replay changes neither;
 *   - one pending attempt per order; a newer attempt supersedes the older;
 *   - the paid attempt is matched by charge id, then by the ref the order
 *     held before (a payment link);
 *   - a `failed` event after the success (out of order) changes nothing;
 *   - the 0058 backfill yields exactly one succeeded row per paid order.
 */
import Database from "better-sqlite3";
import { readFileSync, readdirSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { d1Shim, migratedDatabase } from "$lib/server/testing/sqlite-d1";
import { OrderService } from "./order-service";
import {
  isRefundDue,
  recordUnapplied,
  resolveUnapplied,
  unappliedSatang,
  markAttemptFailed,
  methodFromBeamPayload,
  methodFromBeamType,
  paidSatang,
  listMoneyRows,
  listOrderPayments,
  repairUnledgeredPaidOrders,
} from "./payment-ledger";

const NOW = "2026-12-25T10:00:00.000Z";

let sqlite: Database.Database;
let d1: D1Database;

beforeEach(() => {
  sqlite = migratedDatabase();
  d1 = d1Shim(sqlite);
});

function seedOrder(
  db: Database.Database,
  id: string,
  opts: {
    financial?: string;
    status?: string;
    providerName?: string | null;
    providerChargeId?: string | null;
    total?: number;
    paidAt?: string | null;
    externalSource?: string | null;
  } = {},
) {
  db.prepare(
    `INSERT INTO shop_orders
       (id, order_number, email, status, financial_status, provider_name,
        provider_charge_id, subtotal_satang, total_satang, created_at,
        updated_at, paid_at, external_source, external_id)
     VALUES (?, ?, 'buyer@example.com', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    `KHP-${id}`,
    opts.status ?? opts.financial ?? "pending",
    opts.financial ?? "pending",
    opts.providerName === undefined ? "beam" : opts.providerName,
    opts.providerChargeId ?? null,
    opts.total ?? 25000,
    opts.total ?? 25000,
    NOW,
    NOW,
    opts.paidAt ?? null,
    opts.externalSource ?? null,
    opts.externalSource ? `ext-${id}` : null,
  );
}

type TxRow = {
  id: string;
  kind: string;
  provider: string;
  method: string | null;
  provider_ref: string | null;
  provider_charge_id: string | null;
  reference: string | null;
  status: string;
  amount_satang: number;
  processed_at: string | null;
};

const txRows = (orderId: string, db = sqlite) =>
  db
    .prepare(
      `SELECT id, kind, provider, method, provider_ref, provider_charge_id,
              reference, status, amount_satang, processed_at
         FROM shop_payment_transactions WHERE order_id = ?
        ORDER BY created_at, rowid`,
    )
    .all(orderId) as TxRow[];

const order = (id: string) =>
  sqlite
    .prepare(
      `SELECT status, financial_status, provider_charge_id, provider_name,
              payment_method, paid_at
         FROM shop_orders WHERE id = ?`,
    )
    .get(id) as {
    status: string;
    financial_status: string;
    provider_charge_id: string | null;
    provider_name: string | null;
    payment_method: string | null;
    paid_at: string | null;
  };

const svc = () => new OrderService(d1);

describe("0058 backfill", () => {
  const MIGRATIONS = new URL("../../../drizzle", import.meta.url).pathname;
  const files = readdirSync(MIGRATIONS)
    .filter((f) => f.endsWith(".sql"))
    .sort();
  const apply = (db: Database.Database, file: string) => {
    for (const stmt of readFileSync(`${MIGRATIONS}/${file}`, "utf8").split(
      "--> statement-breakpoint",
    )) {
      if (stmt.trim()) db.exec(stmt);
    }
  };

  it("writes exactly one succeeded row per paid order, none for unpaid ones", () => {
    const db = new Database(":memory:");
    db.pragma("foreign_keys = ON");
    for (const f of files.filter((f) => f < "0058")) apply(db, f);

    seedOrder(db, "paid1", {
      financial: "paid",
      providerChargeId: "ch_1",
      total: 12345,
      paidAt: "2026-12-01T00:00:00.000Z",
    });
    seedOrder(db, "refunded1", {
      financial: "refunded",
      providerName: "stripe",
      providerChargeId: "pi_1",
      total: 5000,
      paidAt: "2026-12-02T00:00:00.000Z",
    });
    // Two paid orders sharing a charge id (test data): must not break
    // the unique index; the id stays on the oldest row only.
    seedOrder(db, "dupA", {
      financial: "paid",
      providerChargeId: "ch_dup",
      paidAt: "2026-12-03T00:00:00.000Z",
    });
    seedOrder(db, "dupB", {
      financial: "paid",
      providerChargeId: "ch_dup",
      paidAt: "2026-12-03T00:00:00.000Z",
    });
    seedOrder(db, "emptyCharge", {
      financial: "paid",
      providerChargeId: "",
      paidAt: "2026-12-04T00:00:00.000Z",
    });
    seedOrder(db, "pos1", {
      financial: "paid",
      providerName: null,
      externalSource: "tonbab",
      total: 900,
      paidAt: "2026-12-05T00:00:00.000Z",
    });
    seedOrder(db, "pending1", { providerChargeId: "plink_x" });
    seedOrder(db, "cancelled1", { financial: "cancelled" });

    for (const f of files.filter((f) => f >= "0058")) apply(db, f);

    const all = db
      .prepare(
        `SELECT order_id, COUNT(*) AS n, SUM(amount_satang) AS amt
           FROM shop_payment_transactions GROUP BY order_id`,
      )
      .all() as Array<{ order_id: string; n: number; amt: number }>;
    expect(Object.fromEntries(all.map((r) => [r.order_id, r.n]))).toEqual({
      paid1: 1,
      refunded1: 1,
      dupA: 1,
      dupB: 1,
      emptyCharge: 1,
      pos1: 1,
    });
    // Ledger total equals order total on every backfilled order.
    for (const r of all) {
      const total = (
        db
          .prepare(`SELECT total_satang AS t FROM shop_orders WHERE id = ?`)
          .get(r.order_id) as { t: number }
      ).t;
      expect(r.amt).toBe(total);
    }
    expect(txRows("paid1", db)[0]).toMatchObject({
      kind: "charge",
      provider: "beam",
      provider_charge_id: "ch_1",
      reference: "KHP-paid1",
      status: "succeeded",
      amount_satang: 12345,
      processed_at: "2026-12-01T00:00:00.000Z",
    });
    expect(txRows("refunded1", db)[0]).toMatchObject({ provider: "stripe" });
    expect(txRows("dupA", db)[0].provider_charge_id).toBe("ch_dup");
    expect(txRows("dupB", db)[0].provider_charge_id).toBeNull();
    expect(txRows("emptyCharge", db)[0].provider_charge_id).toBeNull();
    expect(txRows("pos1", db)[0]).toMatchObject({
      kind: "external",
      provider: "external",
      reference: "tonbab:ext-pos1",
    });
  });

  // D1 stops any single statement after 30 s. The duplicate-charge check
  // used to be a correlated subquery per paid order with no index to use,
  // so the backfill grew with the square of the order count (~20 s at 15k
  // orders) and blocked the upgrade on a large shop.
  it("backfills a large shop in linear time (no per-row correlated scan)", () => {
    const db = new Database(":memory:");
    db.pragma("foreign_keys = ON");
    for (const f of files.filter((f) => f < "0058")) apply(db, f);
    const N = 20_000;
    const ins = db.prepare(
      `INSERT INTO shop_orders
         (id, order_number, email, status, financial_status, provider_name,
          provider_charge_id, subtotal_satang, total_satang, created_at,
          updated_at, paid_at)
       VALUES (?, ?, 'buyer@example.com', 'paid', 'paid', 'beam', ?, 100, 100,
               ?, ?, ?)`,
    );
    db.transaction(() => {
      for (let i = 0; i < N; i++) {
        // Every 10th order reuses an earlier charge id (test data).
        const charge = i % 10 === 9 ? `ch_${i - 9}` : `ch_${i}`;
        ins.run(
          `o${String(i).padStart(6, "0")}`,
          `N${i}`,
          charge,
          NOW,
          NOW,
          NOW,
        );
      }
    })();

    const sql = readFileSync(
      `${MIGRATIONS}/0058_shop_payment_transactions.sql`,
      "utf8",
    ).split("--> statement-breakpoint");
    const backfill = sql.find((s) =>
      s.includes("INSERT INTO `shop_payment_transactions`"),
    )!;
    for (const s of sql.slice(0, sql.indexOf(backfill))) {
      if (s.trim()) db.exec(s);
    }
    const plan = db
      .prepare(`EXPLAIN QUERY PLAN ${backfill.replace(/^\s*--.*$/gm, "")}`)
      .all() as Array<{ detail: string }>;
    expect(plan.map((p) => p.detail).join("\n")).not.toMatch(/CORRELATED/);

    const started = Date.now();
    for (const s of sql.slice(sql.indexOf(backfill))) {
      if (s.trim()) db.exec(s);
    }
    expect(Date.now() - started).toBeLessThan(5_000);

    const counts = db
      .prepare(
        `SELECT COUNT(*) AS n, COUNT(provider_charge_id) AS withCharge
           FROM shop_payment_transactions`,
      )
      .get() as { n: number; withCharge: number };
    expect(counts).toEqual({ n: N, withCharge: N - N / 10 });
    // The duplicate keeps no charge id; the oldest order keeps it.
    expect(txRows("o000009", db)[0].provider_charge_id).toBeNull();
    expect(txRows("o000000", db)[0].provider_charge_id).toBe("ch_0");
  });
});

describe("attempts", () => {
  it("QR then link fallback: two rows, only the newest pending", async () => {
    seedOrder(sqlite, "o1");
    expect(
      await svc().attachProviderCharge({
        orderId: "o1",
        providerChargeId: "ch_qr",
        providerName: "beam",
        method: "promptpay",
      }),
    ).toBe(true);
    expect(
      await svc().attachProviderCharge({
        orderId: "o1",
        providerChargeId: "plink_1",
        providerName: "beam",
        method: null,
        attempt: "a2",
      }),
    ).toBe(true);
    const rows = txRows("o1");
    expect(rows.map((r) => [r.provider_ref, r.status, r.method])).toEqual([
      ["ch_qr", "cancelled", "promptpay"],
      ["plink_1", "pending", null],
    ]);
    expect(rows.every((r) => r.amount_satang === 25000)).toBe(true);
    expect(rows[1].reference).toBe("KHP-o1");
    expect(order("o1").provider_charge_id).toBe("plink_1");
  });

  it("a double-submitted attach (same ref) keeps one row; re-attaching a superseded ref revives it", async () => {
    seedOrder(sqlite, "o2");
    const attach = (ref: string) =>
      svc().attachProviderCharge({
        orderId: "o2",
        providerChargeId: ref,
        providerName: "beam",
      });
    await attach("ch_a");
    await attach("ch_a");
    expect(txRows("o2")).toHaveLength(1);
    await attach("ch_b");
    await attach("ch_a");
    expect(txRows("o2").map((r) => [r.provider_ref, r.status])).toEqual([
      ["ch_a", "pending"],
      ["ch_b", "cancelled"],
    ]);
  });

  it("racing attaches leave exactly one pending row, matching the order", async () => {
    seedOrder(sqlite, "o3");
    await Promise.all(
      ["r1", "r2", "r3", "r4"].map((ref) =>
        svc().attachProviderCharge({
          orderId: "o3",
          providerChargeId: ref,
          providerName: "beam",
        }),
      ),
    );
    const pending = txRows("o3").filter((r) => r.status === "pending");
    expect(pending).toHaveLength(1);
    expect(pending[0].provider_ref).toBe(order("o3").provider_charge_id);
  });

  it("attaching to an order that is no longer pending records nothing", async () => {
    seedOrder(sqlite, "o4", {
      financial: "paid",
      providerChargeId: "ch_paid",
      paidAt: NOW,
    });
    expect(
      await svc().attachProviderCharge({
        orderId: "o4",
        providerChargeId: "ch_late",
        providerName: "beam",
      }),
    ).toBe(false);
    expect(txRows("o4")).toHaveLength(0);
    expect(order("o4").provider_charge_id).toBe("ch_paid");
  });
});

describe("markPaid writes the ledger in the same batch", () => {
  async function linkAttempt(id: string) {
    seedOrder(sqlite, id);
    await svc().attachProviderCharge({
      orderId: id,
      providerChargeId: `plink_${id}`,
      providerName: "beam",
    });
  }

  it("a payment-link attempt is matched by the old ref and gets the real charge id", async () => {
    await linkAttempt("p1");
    const paid = await svc().markPaid({
      orderId: "p1",
      providerChargeId: "ch_real_p1",
      provider: "beam",
      method: "card",
    });
    expect(paid.justPaid).toBe(true);
    expect(txRows("p1")).toEqual([
      expect.objectContaining({
        provider_ref: "plink_p1",
        provider_charge_id: "ch_real_p1",
        status: "succeeded",
        method: "card",
        amount_satang: 25000,
        processed_at: paid.paidAt,
      }),
    ]);
    expect(order("p1")).toMatchObject({
      financial_status: "paid",
      payment_method: "card",
    });
    expect(paid.paymentMethod).toBe("card");
    expect(await paidSatang(d1, "p1")).toBe(25000);
  });

  it("a replayed / duplicate settle adds no second success and changes nothing", async () => {
    await linkAttempt("p2");
    await svc().markPaid({ orderId: "p2", providerChargeId: "ch_p2" });
    const before = txRows("p2");
    const again = await svc().markPaid({
      orderId: "p2",
      providerChargeId: "ch_p2",
    });
    expect(again.justPaid).toBe(false);
    // A second, different charge on the paid order is not applied here
    // either: markPaid's CAS is the decision-maker.
    await svc().markPaid({ orderId: "p2", providerChargeId: "ch_other" });
    expect(txRows("p2")).toEqual(before);
    expect(txRows("p2").filter((r) => r.status === "succeeded")).toHaveLength(
      1,
    );
    expect(order("p2").provider_charge_id).toBe("ch_p2");
  });

  it("money landing on a superseded QR marks THAT row and closes the newer attempt", async () => {
    seedOrder(sqlite, "p3");
    await svc().attachProviderCharge({
      orderId: "p3",
      providerChargeId: "ch_old_qr",
      providerName: "beam",
      method: "promptpay",
    });
    await svc().attachProviderCharge({
      orderId: "p3",
      providerChargeId: "plink_new",
      providerName: "beam",
    });
    await svc().markPaid({
      orderId: "p3",
      providerChargeId: "ch_old_qr",
      provider: "beam",
    });
    expect(txRows("p3").map((r) => [r.provider_ref, r.status])).toEqual([
      ["ch_old_qr", "succeeded"],
      ["plink_new", "cancelled"],
    ]);
    expect(order("p3").payment_method).toBe("promptpay");
  });

  it("an order pending since before the ledger (no rows) gets one succeeded row", async () => {
    seedOrder(sqlite, "p4", { providerChargeId: "plink_legacy" });
    await svc().markPaid({
      orderId: "p4",
      providerChargeId: "ch_p4",
      provider: "beam",
    });
    expect(txRows("p4")).toEqual([
      expect.objectContaining({
        kind: "charge",
        provider: "beam",
        provider_charge_id: "ch_p4",
        status: "succeeded",
        amount_satang: 25000,
      }),
    ]);
  });

  it("a cancelled order stays cancelled and gets no ledger success", async () => {
    await linkAttempt("p5");
    sqlite
      .prepare(
        `UPDATE shop_orders SET financial_status = 'cancelled', status = 'cancelled' WHERE id = 'p5'`,
      )
      .run();
    const res = await svc().markPaid({
      orderId: "p5",
      providerChargeId: "ch_p5",
    });
    expect(res.justPaid).toBe(false);
    expect(txRows("p5").map((r) => r.status)).toEqual(["pending"]);
    expect(order("p5").financial_status).toBe("cancelled");
  });

  it("two different charges racing: one winner, one succeeded row", async () => {
    await linkAttempt("p6");
    const results = await Promise.all([
      svc().markPaid({ orderId: "p6", providerChargeId: "ch_a" }),
      svc().markPaid({ orderId: "p6", providerChargeId: "ch_b" }),
    ]);
    expect(results.filter((r) => r.justPaid)).toHaveLength(1);
    const ok = txRows("p6").filter((r) => r.status === "succeeded");
    expect(ok).toHaveLength(1);
    expect(ok[0].provider_charge_id).toBe(order("p6").provider_charge_id);
  });

  it("a ledger failure rolls the order flip back too (same transaction)", async () => {
    await linkAttempt("p7");
    // Fail the batch's ledger write: the order must not be left paid
    // without its ledger row (and the error surfaces so the webhook
    // answers 5xx and the gateway retries).
    const faulty = {
      ...d1,
      prepare: (sql: string) => {
        const stmt = d1.prepare(sql);
        if (
          !/UPDATE shop_payment_transactions\s+SET status = 'succeeded'/.test(
            sql,
          )
        )
          return stmt;
        const wrap = (s: D1PreparedStatement): D1PreparedStatement =>
          ({
            bind: (...p: unknown[]) => wrap(s.bind(...p)),
            all: async () => {
              throw new Error("injected ledger failure");
            },
            run: async () => {
              throw new Error("injected ledger failure");
            },
          }) as unknown as D1PreparedStatement;
        return wrap(stmt);
      },
      batch: (stmts: D1PreparedStatement[]) => d1.batch(stmts),
    } as unknown as D1Database;
    await expect(
      new OrderService(faulty).markPaid({
        orderId: "p7",
        providerChargeId: "ch_p7",
      }),
    ).rejects.toThrow(/injected ledger failure/);
    expect(order("p7")).toMatchObject({
      financial_status: "pending",
      provider_charge_id: "plink_p7",
      paid_at: null,
    });
    expect(txRows("p7").map((r) => r.status)).toEqual(["pending"]);

    // The retry (gateway redelivery) then settles both together.
    const paid = await svc().markPaid({
      orderId: "p7",
      providerChargeId: "ch_p7",
    });
    expect(paid.justPaid).toBe(true);
    expect(txRows("p7").map((r) => r.status)).toEqual(["succeeded"]);
  });
});

describe("failed attempts and out-of-order events", () => {
  it("failed then succeeded (same charge): the success wins", async () => {
    seedOrder(sqlite, "f1");
    await svc().attachProviderCharge({
      orderId: "f1",
      providerChargeId: "ch_f1",
      providerName: "beam",
    });
    expect(await markAttemptFailed(d1, { orderId: "f1", ref: "ch_f1" })).toBe(
      true,
    );
    expect(txRows("f1")[0].status).toBe("failed");
    expect(order("f1").financial_status).toBe("pending");
    await svc().markPaid({ orderId: "f1", providerChargeId: "ch_f1" });
    expect(txRows("f1").map((r) => r.status)).toEqual(["succeeded"]);
  });

  it("succeeded then a late failed: nothing changes", async () => {
    seedOrder(sqlite, "f2");
    await svc().attachProviderCharge({
      orderId: "f2",
      providerChargeId: "ch_f2",
      providerName: "beam",
    });
    await svc().markPaid({ orderId: "f2", providerChargeId: "ch_f2" });
    expect(await markAttemptFailed(d1, { orderId: "f2", ref: "ch_f2" })).toBe(
      false,
    );
    expect(txRows("f2").map((r) => r.status)).toEqual(["succeeded"]);
    expect(order("f2").financial_status).toBe("paid");
  });

  it("an empty ref never matches anything", async () => {
    seedOrder(sqlite, "f3");
    await svc().attachProviderCharge({
      orderId: "f3",
      providerChargeId: "ch_f3",
      providerName: "beam",
    });
    expect(await markAttemptFailed(d1, { orderId: "f3", ref: "" })).toBe(false);
    expect(txRows("f3")[0].status).toBe("pending");
  });
});

describe("external orders", () => {
  const input = (paid: boolean) => ({
    externalSource: "tonbab",
    externalId: paid ? "TB-1" : "TB-2",
    email: "pos@example.com",
    channel: "tonbab_pos",
    paid,
    items: [
      {
        variantId: "var_x",
        quantity: 1,
        titleSnapshot: "Item",
        skuSnapshot: "SKU-X",
        priceSnapshotSatang: 9000,
      },
    ],
    subtotalSatang: 9000,
    totalSatang: 9000,
  });

  it("a paid import gets one external row (replay adds none); an unpaid one gets none", async () => {
    sqlite.pragma("foreign_keys = OFF"); // no catalog rows for var_x
    const first = await svc().createExternalOrder(input(true));
    await svc().createExternalOrder(input(true));
    expect(txRows(first.orderId)).toEqual([
      expect.objectContaining({
        kind: "external",
        provider: "external",
        status: "succeeded",
        amount_satang: 9000,
        reference: "tonbab:TB-1",
      }),
    ]);
    const unpaid = await svc().createExternalOrder(input(false));
    expect(txRows(unpaid.orderId)).toHaveLength(0);
  });
});

describe("method mapping", () => {
  it("maps Beam payment method types and never guesses", () => {
    expect(methodFromBeamType("QR_PROMPT_PAY")).toBe("promptpay");
    expect(methodFromBeamType("CARD")).toBe("card");
    expect(methodFromBeamType("TRUEMONEY")).toBe("truemoney");
    expect(methodFromBeamType("LINE_PAY")).toBe("linepay");
    expect(methodFromBeamType("SOMETHING_NEW")).toBeNull();
    expect(methodFromBeamType(undefined)).toBeNull();
    expect(
      methodFromBeamPayload({ paymentMethod: { paymentMethodType: "CARD" } }),
    ).toBe("card");
    expect(methodFromBeamPayload({ paymentMethodType: "QR_PROMPT_PAY" })).toBe(
      "promptpay",
    );
    expect(methodFromBeamPayload({ chargeId: "x" })).toBeNull();
    expect(methodFromBeamPayload(null)).toBeNull();
  });
});

describe("unapplied rows (0059)", () => {
  it("the attempt the money landed on becomes the unapplied row; a replay records nothing", async () => {
    seedOrder(sqlite, "un1");
    await svc().attachProviderCharge({
      orderId: "un1",
      providerChargeId: "ch_un1",
      providerName: "beam",
    });
    const first = await recordUnapplied(d1, {
      orderId: "un1",
      provider: "beam",
      captureId: "ch_un1",
      amountSatang: 100,
      reason: "unapplied: amount 100 != order total 25000",
    });
    expect(first).toMatch(/^ptx_/);
    const replay = await recordUnapplied(d1, {
      orderId: "un1",
      provider: "beam",
      captureId: "ch_un1",
      amountSatang: 100,
      reason: "again",
    });
    expect(replay).toBeNull();
    expect(txRows("un1").map((r) => [r.status, r.amount_satang])).toEqual([
      ["unapplied", 100],
    ]);
    expect(await unappliedSatang(d1, "un1")).toBe(100);
    expect(order("un1").financial_status).toBe("pending");
  });

  it("a capture already booked as succeeded can never also be unapplied", async () => {
    seedOrder(sqlite, "un2");
    await svc().attachProviderCharge({
      orderId: "un2",
      providerChargeId: "ch_un2",
      providerName: "beam",
    });
    await svc().markPaid({ orderId: "un2", providerChargeId: "ch_un2" });
    expect(
      await recordUnapplied(d1, {
        orderId: "un2",
        provider: "beam",
        captureId: "ch_un2",
        amountSatang: 25000,
        reason: "x",
      }),
    ).toBeNull();
    expect(txRows("un2").map((r) => r.status)).toEqual(["succeeded"]);
  });

  it("resolve by capture id clears refund-due; integers only", async () => {
    seedOrder(sqlite, "un3", { financial: "cancelled" });
    await recordUnapplied(d1, {
      orderId: "un3",
      provider: "beam",
      captureId: "ch_un3",
      amountSatang: 25000,
      reason: "paid after cancel",
    });
    expect(isRefundDue(await unappliedSatang(d1, "un3"))).toBe(true);
    expect(
      await resolveUnapplied(d1, {
        orderId: "un3",
        captureId: "ch_un3",
        provider: "beam",
        by: "u1",
        note: "refunded",
      }),
    ).toBe(true);
    expect(isRefundDue(await unappliedSatang(d1, "un3"))).toBe(false);
    await expect(
      recordUnapplied(d1, {
        orderId: "un3",
        provider: "beam",
        captureId: "ch_x",
        amountSatang: 1.5,
        reason: "x",
      }),
    ).rejects.toThrow(/integer/);
  });
});

describe("orders paid by pre-ledger code after 0058 ran", () => {
  // Publish applies migrations before the new Worker is live, and a
  // rollback restores the old code but not the schema. The old markPaid
  // then sets paid_at and the charge id and writes no ledger row; the
  // one-time 0058 backfill has already run.
  const oldMarkPaid = (id: string, charge: string) =>
    sqlite
      .prepare(
        `UPDATE shop_orders SET status = 'paid', financial_status = 'paid',
           provider_charge_id = ?, paid_at = ?, updated_at = ? WHERE id = ?`,
      )
      .run(charge, NOW, NOW, id);

  it("readers report the payment (one succeeded row, from the order)", async () => {
    seedOrder(sqlite, "o_rb", { total: 300000 });
    oldMarkPaid("o_rb", "ch_rb");

    expect(await paidSatang(d1, "o_rb")).toBe(300000);
    const rows = await listMoneyRows(d1, ["o_rb"]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      orderId: "o_rb",
      kind: "charge",
      provider: "beam",
      providerChargeId: "ch_rb",
      reference: "KHP-o_rb",
      status: "succeeded",
      amountSatang: 300000,
      processedAt: NOW,
    });
    expect(await listOrderPayments(d1, "o_rb")).toHaveLength(1);
    // Idempotent: nothing left to repair, nothing added.
    expect(await repairUnledgeredPaidOrders(d1, ["o_rb"])).toBe(0);
    expect(txRows("o_rb")).toHaveLength(1);
  });

  it("an attempt the new code opened is closed; a charge id already booked elsewhere is left off", async () => {
    seedOrder(sqlite, "o_new", { providerChargeId: "plink_1" });
    sqlite
      .prepare(
        `INSERT INTO shop_payment_transactions
           (id, order_id, kind, provider, provider_ref, status, amount_satang,
            created_at, updated_at)
         VALUES ('ptx_att', 'o_new', 'charge', 'beam', 'plink_1', 'pending',
                 25000, ?, ?)`,
      )
      .run(NOW, NOW);
    oldMarkPaid("o_new", "ch_shared");
    // Another order already holds a succeeded row for the same charge.
    seedOrder(sqlite, "o_other", {
      financial: "paid",
      providerChargeId: "ch_shared",
      paidAt: NOW,
    });
    sqlite
      .prepare(
        `INSERT INTO shop_payment_transactions
           (id, order_id, kind, provider, provider_charge_id, status,
            amount_satang, created_at, updated_at)
         VALUES ('ptx_o', 'o_other', 'charge', 'beam', 'ch_shared',
                 'succeeded', 25000, ?, ?)`,
      )
      .run(NOW, NOW);

    expect(
      await repairUnledgeredPaidOrders(d1, ["o_new", "o_other", "o_new"]),
    ).toBe(1);
    const rows = txRows("o_new");
    expect(rows.map((r) => [r.id, r.status])).toEqual([
      ["ptx_att", "cancelled"],
      [expect.stringMatching(/^ptx_rp_/), "succeeded"],
    ]);
    expect(rows[1]).toMatchObject({
      provider_ref: "ch_shared",
      provider_charge_id: null,
      amount_satang: 25000,
    });
    expect(txRows("o_other")).toHaveLength(1);
  });

  it("unpaid, cancelled and already-ledgered orders are left alone", async () => {
    seedOrder(sqlite, "o_pending");
    seedOrder(sqlite, "o_cancel", { financial: "cancelled" });
    seedOrder(sqlite, "o_ok", { providerChargeId: "ch_ok" });
    await svc().markPaid({ orderId: "o_ok", providerChargeId: "ch_ok" });
    expect(
      await repairUnledgeredPaidOrders(d1, ["o_pending", "o_cancel", "o_ok"]),
    ).toBe(0);
    expect(txRows("o_pending")).toEqual([]);
    expect(txRows("o_cancel")).toEqual([]);
    expect(txRows("o_ok")).toHaveLength(1);
  });
});
