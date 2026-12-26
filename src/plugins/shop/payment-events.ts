/**
 * Raw gateway event log (0059): one row per payment decision — what the
 * gateway (or the status poll, the cron sweep, an admin) told us, and
 * what we did with it.
 *
 * - Best-effort: a log write NEVER fails or delays the money path. Every
 *   error is swallowed and logged to the console.
 * - PII-free by construction: payloads are reduced to a WHITELIST of
 *   payment fields (ids, status, amount, currency, method type). Names,
 *   emails, phones, card details and free-text descriptions never reach
 *   the table.
 * - Bounded: detail ≤ 1000 chars, payload ≤ 64 KB; rows older than
 *   PAYMENT_EVENT_RETENTION_DAYS are deleted by the shop cron sweep.
 */
import { nanoid } from "nanoid";
import { dbErrorMessage } from "$lib/db-error";
import type { PaymentEventOutcome, PaymentEventSource } from "./schema-cart";

export const PAYMENT_EVENT_RETENTION_DAYS = 180;
const MAX_DETAIL = 1000;
const MAX_PAYLOAD = 65536;

export type PaymentEventInput = {
  provider: string;
  source: PaymentEventSource;
  outcome: PaymentEventOutcome;
  eventType?: string | null;
  providerChargeId?: string | null;
  reference?: string | null;
  amountSatang?: number | null;
  currency?: string | null;
  orderId?: string | null;
  transactionId?: string | null;
  detail?: string | null;
  /** Already-sanitized payload (see sanitize*Payload). */
  payload?: unknown;
};

/** Fields of a Beam payload that are safe to keep (no PII). */
const BEAM_KEYS = [
  "chargeId",
  "paymentLinkId",
  "refundId",
  "referenceId",
  "status",
  "amount",
  "currency",
  "failureCode",
  "createdAt",
  "updatedAt",
  "paymentMethodType",
] as const;

/** Whitelisted copy of a Beam webhook / charge body. */
export function sanitizeBeamPayload(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== "object") return {};
  const r = raw as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const k of BEAM_KEYS) {
    const v = r[k];
    if (typeof v === "string" || typeof v === "number") out[k] = v;
  }
  const pm = r.paymentMethod;
  if (pm && typeof pm === "object") {
    const t = (pm as Record<string, unknown>).paymentMethodType;
    if (typeof t === "string") out.paymentMethod = { paymentMethodType: t };
  }
  const order = r.order;
  if (order && typeof order === "object") {
    const o = order as Record<string, unknown>;
    const safe: Record<string, unknown> = {};
    for (const k of ["netAmount", "currency", "referenceId"]) {
      const v = o[k];
      if (typeof v === "string" || typeof v === "number") safe[k] = v;
    }
    out.order = safe;
  }
  return out;
}

/** Whitelisted copy of a Stripe event (type + session ids and money only). */
export function sanitizeStripePayload(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== "object") return {};
  const r = raw as Record<string, unknown>;
  const obj = (r.data as { object?: Record<string, unknown> } | undefined)
    ?.object;
  const out: Record<string, unknown> = {};
  if (typeof r.id === "string") out.id = r.id;
  if (typeof r.type === "string") out.type = r.type;
  if (obj && typeof obj === "object") {
    const safe: Record<string, unknown> = {};
    for (const k of [
      "id",
      "object",
      "payment_intent",
      "client_reference_id",
      "amount_total",
      "amount",
      "amount_refunded",
      "currency",
      "payment_status",
      "status",
    ]) {
      const v = obj[k];
      if (typeof v === "string" || typeof v === "number") safe[k] = v;
    }
    out.object = safe;
  }
  return out;
}

function clip(s: string | null | undefined, max: number): string | null {
  if (s == null) return null;
  return s.length > max ? s.slice(0, max) : s;
}

/** Append one event. Never throws. */
export async function logPaymentEvent(
  d1: D1Database,
  input: PaymentEventInput,
  now = new Date(),
): Promise<void> {
  try {
    let payload: string | null = null;
    if (input.payload !== undefined) {
      payload = JSON.stringify(input.payload);
      if (payload.length > MAX_PAYLOAD) payload = null;
    }
    await d1
      .prepare(
        `INSERT INTO shop_payment_events
           (id, provider, source, event_type, provider_charge_id, reference,
            amount_satang, currency, order_id, transaction_id, outcome,
            detail, payload, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8,
                 (SELECT id FROM shop_orders WHERE id = ?9), ?10, ?11, ?12, ?13, ?14)`,
      )
      .bind(
        `pev_${nanoid()}`,
        input.provider,
        input.source,
        clip(input.eventType ?? null, 200),
        clip(input.providerChargeId ?? null, 200),
        clip(input.reference ?? null, 200),
        Number.isInteger(input.amountSatang) ? input.amountSatang : null,
        clip(input.currency ?? null, 10),
        input.orderId ?? null,
        input.transactionId ?? null,
        input.outcome,
        clip(input.detail ?? null, MAX_DETAIL),
        payload,
        now.toISOString(),
      )
      .run();
  } catch (err) {
    console.warn(
      "[shop.payment-events] could not log event:",
      err instanceof Error ? dbErrorMessage(err) : err,
    );
  }
}

/** Delete events older than the retention window. Returns rows deleted. */
export async function prunePaymentEvents(
  d1: D1Database,
  now = new Date(),
  days = PAYMENT_EVENT_RETENTION_DAYS,
): Promise<number> {
  const cutoff = new Date(now.getTime() - days * 86_400_000).toISOString();
  const res = await d1
    .prepare(`DELETE FROM shop_payment_events WHERE created_at < ?1`)
    .bind(cutoff)
    .run();
  return (res.meta as { changes?: number } | undefined)?.changes ?? 0;
}

/** Latest events for one order (admin order page). */
export async function listOrderPaymentEvents(
  d1: D1Database,
  orderId: string,
  limit = 50,
): Promise<
  Array<{
    id: string;
    provider: string;
    source: string;
    eventType: string | null;
    outcome: string;
    amountSatang: number | null;
    detail: string | null;
    createdAt: string;
  }>
> {
  const res = await d1
    .prepare(
      `SELECT id, provider, source, event_type AS eventType, outcome,
              amount_satang AS amountSatang, detail, created_at AS createdAt
         FROM shop_payment_events WHERE order_id = ?1
        ORDER BY created_at DESC LIMIT ?2`,
    )
    .bind(orderId, limit)
    .all();
  return (res.results ?? []) as Array<{
    id: string;
    provider: string;
    source: string;
    eventType: string | null;
    outcome: string;
    amountSatang: number | null;
    detail: string | null;
    createdAt: string;
  }>;
}
