/**
 * v1 discount row → engine shape, so one engine serves both.
 *
 * A v1 row is `fixed_satang` or `percent` off the whole order, or free
 * shipping. It combines with nothing (best of one), its minimum is
 * measured on the goods subtotal, and its caps are the row's caps.
 */
import type { ShopDiscountCode } from "../schema-discount";
import type { PromotionV2 } from "./types";

export type V1DiscountRow = Pick<
  ShopDiscountCode,
  | "id"
  | "code"
  | "method"
  | "kind"
  | "valueSatang"
  | "valuePercent"
  | "maxRedemptions"
  | "maxPerCustomer"
  | "minOrderSatang"
  | "startsAt"
  | "endsAt"
  | "active"
  | "createdAt"
>;

export function normalizeV1(row: V1DiscountRow): PromotionV2 {
  const base = {
    id: row.id,
    engineVersion: 1 as const,
    method: row.method,
    code: row.code,
    minSubtotalSatang: row.minOrderSatang ?? null,
    startsAt: row.startsAt ?? null,
    endsAt: row.endsAt ?? null,
    active: Boolean(row.active),
    maxRedemptions: row.maxRedemptions ?? null,
    maxPerCustomer: row.maxPerCustomer ?? null,
    combinesWith: null,
    priority: 0,
    createdAt: row.createdAt,
  };
  switch (row.kind) {
    case "free_shipping":
      return { ...base, type: "free_shipping", class: "shipping", value: null };
    case "percent":
      return {
        ...base,
        type: "amount_off_order",
        class: "order",
        value: {
          kind: "percent",
          percent: row.valuePercent ?? 0,
          fixedSatang: null,
          maxDiscountSatang: null,
        },
      };
    case "fixed_satang":
      return {
        ...base,
        type: "amount_off_order",
        class: "order",
        value: {
          kind: "fixed",
          percent: null,
          fixedSatang: row.valueSatang ?? 0,
          maxDiscountSatang: null,
        },
      };
  }
}
