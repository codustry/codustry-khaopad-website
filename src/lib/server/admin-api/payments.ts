/**
 * Admin API: record a payment collected outside Khao Pad
 * (`POST /orders/{id}/payments`, scope `payments:write`). PR 7.
 *
 * Today: cash on delivery only. Goes through `recordCodCollection`, the
 * same path as the staff "Record payment" form (method cod), so the
 * ledger row, markPaid, receipt, stock commit and `order.paid` webhook
 * are identical. Idempotent twice over:
 *   - the generic Idempotency-Key replay (24 h, ./idempotency.ts);
 *   - `source_ref`: the same order + source_ref is one payment forever.
 *     A replay answers 200 with the order; the same source_ref with a
 *     different amount is 409 `source_ref_reused`.
 *
 * Contract: $lib/server/connectors/payments-contract.ts, docs/admin-api.md.
 */
import { logAudit } from "$lib/server/audit";
import type { BackgroundPlatform } from "$lib/server/background";
import type { ContentProvider } from "$lib/server/content/types";
import {
  validatePaymentRecordRequest,
  type PaymentConflictReason,
  type PaymentRecordRequest,
} from "$lib/server/connectors/payments-contract";
import { recordCodCollection, reloadOrder } from "$plugins/shop/cod.server";
import { AdminApiError } from "./errors";
import { getOrderRow, serializeOrders } from "./orders";

export function parsePaymentBody(body: unknown): PaymentRecordRequest {
  const v = validatePaymentRecordRequest(body);
  if (!v.ok) {
    throw new AdminApiError(400, "invalid_request", v.errors.join("; "), {
      errors: v.errors,
    });
  }
  const b = body as PaymentRecordRequest;
  return {
    source_ref: b.source_ref,
    method: b.method,
    amount_satang: b.amount_satang,
    currency: "THB",
    collected_at: b.collected_at ?? null,
    note: b.note?.trim() || null,
  };
}

export async function recordOrderPayment(
  deps: {
    env: App.Platform["env"];
    content: ContentProvider;
    platform: BackgroundPlatform;
    apiKey: { id: string; label: string };
    request: Request;
    url: URL;
  },
  idOrNumber: string,
  input: PaymentRecordRequest,
  opts: { includeCustomer: boolean },
): Promise<{ status: 200 | 201; body: unknown }> {
  const { env, content, platform, apiKey } = deps;
  const row = await getOrderRow(env.DB, idOrNumber);
  if (!row) {
    throw new AdminApiError(404, "not_found", `Order ${idOrNumber} not found.`);
  }
  const note =
    [input.collected_at ? `collected ${input.collected_at}` : null, input.note]
      .filter(Boolean)
      .join(" · ") || null;
  const res = await recordCodCollection(
    { env, content, url: deps.url, request: deps.request, platform },
    {
      order: row,
      sourceRef: input.source_ref,
      amountSatang: input.amount_satang,
      note,
      createdBy: `api:${apiKey.label}`.slice(0, 120),
      via: "api",
    },
  );
  if (!res.ok) {
    const reason: PaymentConflictReason =
      res.reason === "ref_conflict" ? "source_ref_reused" : res.reason;
    const messages: Record<PaymentConflictReason, string> = {
      not_cod: "The order was not placed as cash on delivery.",
      not_pending: "The order is no longer awaiting payment.",
      amount_mismatch: "amount_satang must equal the order total.",
      source_ref_reused:
        "source_ref was already recorded on this order with another amount.",
    };
    throw new AdminApiError(409, "conflict", messages[reason], {
      reason,
      financial_status: row.financialStatus,
      ...(reason === "amount_mismatch"
        ? { total_satang: row.totalSatang }
        : {}),
    });
  }
  if (res.created) {
    await logAudit(env.DB, null, "order.payment_recorded", row.id, {
      via: "admin_api",
      apiKeyId: apiKey.id,
      method: input.method,
      amountSatang: input.amount_satang,
      sourceRef: input.source_ref,
      transactionId: res.txId,
    });
  }
  const fresh = await reloadOrder(env.DB, row.id);
  const [body] = await serializeOrders(env.DB, fresh ? [fresh] : [row], opts);
  return { status: res.created ? 201 : 200, body };
}
