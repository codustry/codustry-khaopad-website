/**
 * Cash on delivery (PR 7). Pure rules; storage is in cod.server.ts.
 *
 * ## Money rule
 *
 * A COD order is placed `pending` and stays pending until the cash is
 * collected. Only two things record the collection, both through the
 * same markPaid path as every other payment:
 *
 *   - staff, with "Record payment" (method `cod`) on the order page;
 *   - a back-office connector, with `POST /api/v1/admin/orders/{id}/payments`
 *     (scope `payments:write`, never granted by default), idempotent by
 *     its `source_ref`.
 *
 * The amount must equal the order total. Nothing else ever marks a COD
 * order paid.
 *
 * ## What is different for COD
 *
 *   - It may be **fulfilled (and delivered) while unpaid**: the parcel has
 *     to leave before the cash can come back. Every other unpaid order is
 *     still refused. See `canFulfilUnpaid`.
 *   - Its stock stays held (not sold) until the collection is recorded:
 *     holds are extended to `COD_HOLD_MS` and the pending-order expiry
 *     sweep skips COD orders. A refused parcel is handled by cancelling
 *     the order, which releases the holds.
 *   - An optional fee is added at checkout. It is part of the delivery
 *     charge (`shipping_satang`, so VAT and the total stay one formula);
 *     `cod_fee_satang` records the portion that is the COD fee.
 *   - Refunds are recorded offline (money goes back outside Khao Pad).
 */
import type {
  ChargeResult,
  PaymentProvider,
  RefundInput,
  RefundResult,
  WebhookVerifyResult,
} from "./payment";
import { noWebhooks, offlineRefund } from "./promptpay-direct";

/** Provider name of a COD order (and of its collection). */
export const COD_PROVIDER = "cod";
/** Ledger / order payment method of a COD collection. */
export const COD_METHOD = "cod";
/** site_settings key (JSON). */
export const COD_SETTINGS_KEY = "shop.payments.cod";

/** How long a COD order keeps its stock held: delivery plus remittance. */
export const COD_HOLD_DAYS = 45;
export const COD_HOLD_MS = COD_HOLD_DAYS * 24 * 60 * 60 * 1000;

/** Limits the settings form enforces. */
export const COD_LIMITS = {
  /** Highest fee: 1,000 baht. */
  maxFeeSatang: 100_000,
  /** Highest order cap: 1,000,000 baht. */
  maxOrderSatang: 100_000_000,
  maxZones: 50,
} as const;

export type CodSettings = {
  enabled: boolean;
  /** Added to the delivery charge of a COD order. 0 = no fee. */
  feeSatang: number;
  /** Highest order total (fee included) that may be paid COD. 0 = no cap. */
  maxOrderSatang: number;
  /** Shipping zone ids where COD is offered. Empty = every zone. */
  allowedZones: string[];
};

export const DEFAULT_COD_SETTINGS: CodSettings = {
  enabled: false,
  feeSatang: 0,
  maxOrderSatang: 0,
  allowedZones: [],
};

const satangIn = (v: unknown, max: number): number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 0 && v <= max
    ? v
    : 0;

/** Lenient read of the stored JSON: anything odd falls back to "off". */
export function parseCodSettings(raw: unknown): CodSettings {
  let v: unknown = raw;
  if (typeof raw === "string") {
    try {
      v = JSON.parse(raw);
    } catch {
      return { ...DEFAULT_COD_SETTINGS };
    }
  }
  if (!v || typeof v !== "object") return { ...DEFAULT_COD_SETTINGS };
  const o = v as Record<string, unknown>;
  const zones = Array.isArray(o.allowedZones)
    ? [
        ...new Set(
          o.allowedZones.filter(
            (z): z is string =>
              typeof z === "string" && z.length > 0 && z.length <= 64,
          ),
        ),
      ].slice(0, COD_LIMITS.maxZones)
    : [];
  return {
    enabled: o.enabled === true,
    feeSatang: satangIn(o.feeSatang, COD_LIMITS.maxFeeSatang),
    maxOrderSatang: satangIn(o.maxOrderSatang, COD_LIMITS.maxOrderSatang),
    allowedZones: zones,
  };
}

export type CodProblem = "disabled" | "no_shipping" | "zone" | "over_max";

/**
 * Why COD cannot be used for this checkout, or null when it can.
 * `totalSatang` is the order total INCLUDING the COD fee.
 */
export function codProblem(
  settings: CodSettings,
  input: { totalSatang: number; zoneId: string | null; shipsGoods: boolean },
): CodProblem | null {
  if (!settings.enabled) return "disabled";
  // Cash is collected by the courier, so there must be a parcel.
  if (!input.shipsGoods) return "no_shipping";
  if (
    settings.allowedZones.length > 0 &&
    (!input.zoneId || !settings.allowedZones.includes(input.zoneId))
  ) {
    return "zone";
  }
  if (
    settings.maxOrderSatang > 0 &&
    input.totalSatang > settings.maxOrderSatang
  )
    return "over_max";
  return null;
}

/**
 * The one exception to "only paid orders ship": an unpaid COD order.
 * Mirrored in SQL by `markFulfilled` / `markDelivered`.
 */
export function canFulfilUnpaid(order: {
  financialStatus: string;
  providerName: string | null;
}): boolean {
  return (
    order.financialStatus === "pending" && order.providerName === COD_PROVIDER
  );
}

/** The pending attempt reference of a COD order (stable per order). */
export function codRef(orderNumber: string): string {
  return `cod_${orderNumber}`;
}

/** A connector's reference for one collection: printable, 1–128 chars. */
export const COD_SOURCE_REF_RE = /^[\x21-\x7e]{1,128}$/;

/**
 * Deterministic ledger id for one collection: the same order and the
 * same reference always give the same id, so a replay can never record
 * the cash twice (the ledger id is the primary key).
 */
export async function codCollectionTxId(
  orderId: string,
  sourceRef: string,
): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`cod:${orderId}:${sourceRef}`),
  );
  const hex = Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
  return `ptx_cod_${hex.slice(0, 24)}`;
}

/** `cod`: collected by the courier; refunds are recorded offline. */
export class CodPaymentProvider implements PaymentProvider {
  readonly name = COD_PROVIDER;
  readonly capabilities = { partialRefunds: true };

  async createCharge(): Promise<ChargeResult> {
    return {
      ok: false,
      code: "COD_NO_CHARGE",
      message: "Cash on delivery is collected by the courier",
    };
  }

  async refund(input: RefundInput): Promise<RefundResult> {
    return offlineRefund(input);
  }

  verifyWebhook(): WebhookVerifyResult {
    return noWebhooks();
  }
}
