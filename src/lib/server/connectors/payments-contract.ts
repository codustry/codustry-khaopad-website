/**
 * Payments (PR 7): connector contract for recording money collected
 * outside Khao Pad. Today that is cash on delivery: the courier collects,
 * the back office (for example Tonbab) reconciles the remittance and
 * tells Khao Pad which orders were paid.
 *
 *   POST /api/v1/admin/orders/{id}/payments     scope: payments:write
 *
 * The human-readable contract is docs/admin-api.md; the fixtures
 * `contracts/connectors/fixtures/payments.post.request.json` and
 * `payments.post.response.json` are the source of truth for shapes and
 * are checked against the validators here (and against the live
 * endpoint in admin-api.integration.node.test.ts).
 *
 * Additive to api_version 2026-12-25. Money is integer satang; times are
 * ISO-8601 UTC.
 */

/** The scope. Never part of a default grant (TONBAB_SCOPES). */
export const PAYMENTS_WRITE_SCOPE = "payments:write" as const;

/** Methods a connector may record. Only cash on delivery for now. */
export const RECORDABLE_PAYMENT_METHODS = ["cod"] as const;
export type RecordablePaymentMethod =
  (typeof RECORDABLE_PAYMENT_METHODS)[number];

/** `source_ref`: printable ASCII, 1–128 chars, never a `slip:` reference. */
export const SOURCE_REF_RE = /^[\x21-\x7e]{1,128}$/;

export type PaymentRecordRequest = {
  /**
   * The connector's own id for this collection (a remittance line). The
   * same order + source_ref is ONE payment forever: a retry, even days
   * later and with another Idempotency-Key, records nothing new.
   */
  source_ref: string;
  method: RecordablePaymentMethod;
  /** Must equal the order's `amounts.total_satang`. */
  amount_satang: number;
  currency: "THB";
  /** When the courier collected the cash, if known (kept in the note). */
  collected_at?: string | null;
  note?: string | null;
};

/** Why a well-formed request was refused (409 `details.reason`). */
export const PAYMENT_CONFLICT_REASONS = [
  /** The order was not placed as cash on delivery. */
  "not_cod",
  /** The order is no longer awaiting payment (paid, cancelled, refunded). */
  "not_pending",
  /** amount_satang is not the order total (`details.total_satang`). */
  "amount_mismatch",
  /** source_ref was already recorded on this order with another amount. */
  "source_ref_reused",
] as const;
export type PaymentConflictReason = (typeof PAYMENT_CONFLICT_REASONS)[number];

export type ValidationResult = { ok: true } | { ok: false; errors: string[] };

const ISO_UTC_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;

/** Shape check of a request body. Every problem is listed. */
export function validatePaymentRecordRequest(body: unknown): ValidationResult {
  const errors: string[] = [];
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, errors: ["body must be a JSON object"] };
  }
  const b = body as Record<string, unknown>;
  const known = new Set([
    "source_ref",
    "method",
    "amount_satang",
    "currency",
    "collected_at",
    "note",
  ]);
  for (const k of Object.keys(b)) {
    if (!known.has(k)) errors.push(`${k}: unknown field`);
  }
  if (typeof b.source_ref !== "string" || !SOURCE_REF_RE.test(b.source_ref)) {
    errors.push("source_ref: 1-128 printable ASCII characters, no spaces");
  } else if (/^slip:/i.test(b.source_ref)) {
    errors.push("source_ref: must not start with slip:");
  }
  if (
    typeof b.method !== "string" ||
    !(RECORDABLE_PAYMENT_METHODS as readonly string[]).includes(b.method)
  ) {
    errors.push(`method: one of ${RECORDABLE_PAYMENT_METHODS.join(", ")}`);
  }
  if (
    typeof b.amount_satang !== "number" ||
    !Number.isSafeInteger(b.amount_satang) ||
    b.amount_satang <= 0
  ) {
    errors.push("amount_satang: a positive integer (satang)");
  }
  if (b.currency !== "THB") errors.push("currency: THB");
  if (
    b.collected_at !== undefined &&
    b.collected_at !== null &&
    (typeof b.collected_at !== "string" ||
      !ISO_UTC_RE.test(b.collected_at) ||
      Number.isNaN(Date.parse(b.collected_at)))
  ) {
    errors.push("collected_at: ISO-8601 date-time");
  }
  if (
    b.note !== undefined &&
    b.note !== null &&
    (typeof b.note !== "string" || b.note.length > 500)
  ) {
    errors.push("note: a string of at most 500 characters");
  }
  return errors.length ? { ok: false, errors } : { ok: true };
}

/**
 * Invariants of the order returned after a COD collection (201, or 200
 * on a replay): paid, provider `cod`, and exactly one succeeded payment
 * of the total, recorded as a `manual` row with method `cod` and the
 * request's source_ref as its reference.
 */
export function checkCodCollectedOrder(
  order: unknown,
  request: Pick<PaymentRecordRequest, "source_ref" | "amount_satang">,
): ValidationResult {
  const errors: string[] = [];
  const o = order as {
    financial_status?: unknown;
    amounts?: { total_satang?: unknown; paid_satang?: unknown };
    payment?: { provider?: unknown; method?: unknown } | null;
    payments?: Array<Record<string, unknown>>;
  } | null;
  if (!o || typeof o !== "object")
    return { ok: false, errors: ["not an order"] };
  if (o.financial_status !== "paid") errors.push("financial_status: paid");
  if (o.payment?.provider !== "cod") errors.push("payment.provider: cod");
  if (o.payment?.method !== "cod") errors.push("payment.method: cod");
  const succeeded = (o.payments ?? []).filter((p) => p.status === "succeeded");
  if (succeeded.length !== 1) {
    errors.push("payments: exactly one succeeded entry");
  } else {
    const p = succeeded[0];
    if (p.kind !== "manual") errors.push("payments[].kind: manual");
    if (p.provider !== "cod") errors.push("payments[].provider: cod");
    if (p.method !== "cod") errors.push("payments[].method: cod");
    if (p.reference !== request.source_ref)
      errors.push("payments[].reference: the request's source_ref");
    if (p.amount_satang !== request.amount_satang)
      errors.push("payments[].amount_satang: the request's amount");
  }
  if (o.amounts?.total_satang !== request.amount_satang)
    errors.push("amounts.total_satang: the request's amount");
  if (o.amounts?.paid_satang !== request.amount_satang)
    errors.push("amounts.paid_satang: the request's amount");
  return errors.length ? { ok: false, errors } : { ok: true };
}
