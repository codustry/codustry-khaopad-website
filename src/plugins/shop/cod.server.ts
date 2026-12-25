/**
 * Cash on delivery (PR 7), server side: settings storage and the one
 * function that records a collection. Both the staff "Record payment"
 * form (method `cod`) and `POST /api/v1/admin/orders/{id}/payments` go
 * through `recordCodCollection`, which settles through the same markPaid
 * path as every other payment.
 */
import { drizzle } from "drizzle-orm/d1";
import { eq } from "drizzle-orm";
import { settleBeamPayment, type SettleContext } from "./beam-settle.server";
import {
  COD_METHOD,
  COD_PROVIDER,
  COD_SETTINGS_KEY,
  codCollectionTxId,
  parseCodSettings,
  type CodSettings,
} from "./cod";
import { manualChargeId } from "./payment-ledger";
import { logPaymentEvent } from "./payment-events";
import {
  shopOrders,
  shopPaymentTransactions,
  type ShopOrder,
} from "./schema-cart";

export async function readCodSettings(d1: D1Database): Promise<CodSettings> {
  try {
    const row = await d1
      .prepare(`SELECT value FROM site_settings WHERE key = ?1`)
      .bind(COD_SETTINGS_KEY)
      .first<{ value: string }>();
    return parseCodSettings(row?.value ?? null);
  } catch {
    return parseCodSettings(null);
  }
}

export async function saveCodSettings(
  d1: D1Database,
  settings: CodSettings,
): Promise<void> {
  const now = new Date().toISOString();
  await d1
    .prepare(
      `INSERT INTO site_settings (key, value, updated_at) VALUES (?1, ?2, ?3)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    )
    .bind(COD_SETTINGS_KEY, JSON.stringify(parseCodSettings(settings)), now)
    .run();
}

export type CodCollectionInput = {
  order: ShopOrder;
  /**
   * The caller's reference for this collection (a connector's remittance
   * line, or `staff:<form nonce>`). The same order + reference is one
   * collection, forever.
   */
  sourceRef: string;
  amountSatang: number;
  /** Shown on the ledger row. Omitted (undefined) = `sourceRef`. */
  reference?: string | null;
  note?: string | null;
  /** User id, or `api:<key label>`. */
  createdBy: string;
  via: "staff" | "api";
};

export type CodCollectionResult =
  | {
      ok: true;
      /** false = this reference was already recorded (a replay). */
      created: boolean;
      txId: string;
    }
  | {
      ok: false;
      reason:
        | "not_cod"
        | "not_pending"
        | "amount_mismatch"
        /** The reference was already used with a different amount. */
        | "ref_conflict";
    };

/**
 * Record that the courier collected the cash for a COD order.
 *
 * Idempotent by (order, sourceRef): a replay returns `created: false`
 * and records nothing; the same reference with a different amount is a
 * conflict. Only a pending COD order, only the exact total.
 */
export async function recordCodCollection(
  ctx: SettleContext,
  input: CodCollectionInput,
): Promise<CodCollectionResult> {
  const { env } = ctx;
  const { order } = input;
  const db = drizzle(env.DB);
  const txId = await codCollectionTxId(order.id, input.sourceRef);
  const existing = async () =>
    db
      .select({
        id: shopPaymentTransactions.id,
        amountSatang: shopPaymentTransactions.amountSatang,
      })
      .from(shopPaymentTransactions)
      .where(eq(shopPaymentTransactions.id, txId))
      .get();

  const before = await existing();
  if (before) {
    return before.amountSatang === input.amountSatang
      ? { ok: true, created: false, txId }
      : { ok: false, reason: "ref_conflict" };
  }
  if (order.providerName !== COD_PROVIDER) {
    return { ok: false, reason: "not_cod" };
  }
  if (order.financialStatus !== "pending") {
    return { ok: false, reason: "not_pending" };
  }
  if (input.amountSatang !== order.totalSatang) {
    return { ok: false, reason: "amount_mismatch" };
  }

  const paid = await settleBeamPayment(ctx, order, manualChargeId(txId), {
    provider: COD_PROVIDER,
    method: COD_METHOD,
    manual: {
      txId,
      amountSatang: input.amountSatang,
      // API: the connector's source_ref (so it can find its row);
      // staff: what they typed, or nothing.
      reference:
        input.reference === undefined
          ? input.sourceRef.slice(0, 128)
          : (input.reference?.slice(0, 128) ?? null),
      note: input.note ?? null,
      createdBy: input.createdBy,
      provider: COD_PROVIDER,
    },
  });
  if (!paid.justPaid) {
    // Lost a race: the same reference landed first (replay), or another
    // payment settled the order.
    const after = await existing();
    if (after) {
      return after.amountSatang === input.amountSatang
        ? { ok: true, created: false, txId }
        : { ok: false, reason: "ref_conflict" };
    }
    return { ok: false, reason: "not_pending" };
  }
  await logPaymentEvent(env.DB, {
    provider: COD_PROVIDER,
    source: "admin",
    eventType: "cod.collected",
    providerChargeId: manualChargeId(txId),
    reference: input.sourceRef.slice(0, 200),
    amountSatang: input.amountSatang,
    currency: "THB",
    orderId: order.id,
    transactionId: txId,
    outcome: "recorded",
    detail:
      input.via === "api"
        ? "cash on delivery collected (Admin API)"
        : "cash on delivery collected (staff)",
  });
  return { ok: true, created: true, txId };
}

/** Re-read an order row (after a collection, for the response). */
export async function reloadOrder(
  d1: D1Database,
  id: string,
): Promise<ShopOrder | undefined> {
  return drizzle(d1)
    .select()
    .from(shopOrders)
    .where(eq(shopOrders.id, id))
    .get();
}
