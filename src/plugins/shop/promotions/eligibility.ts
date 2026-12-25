/**
 * Stage 0: gate each candidate before any money is computed.
 *
 * The order of the checks is the order discount-service has always used
 * for v1 rows (active → window → minimum → total cap → per-customer
 * cap), so a v1 code is refused with the same reason as before. The
 * redeem-code checks (status, expiry, binding, per-code uses) sit
 * between the window and the minimum.
 */
import type { Candidate, DiscountRejectReason, EngineInput } from "./types";

/** Σ unit × qty over non-gift lines: what minimums are measured on. */
export function goodsSubtotal(input: Pick<EngineInput, "lines">): number {
  return input.lines.reduce(
    (s, l) => (l.isGift ? s : s + l.unitPriceSatang * l.quantity),
    0,
  );
}

function bindingMatches(
  rc: NonNullable<Candidate["redeemCode"]>,
  customer: EngineInput["customer"],
): boolean | null {
  if (!rc.customerId && !rc.customerEmail && !rc.customerPhone) return true;
  const { userId, email, phone } = customer;
  if (!userId && !email && !phone) return null;
  return Boolean(
    (rc.customerId && userId && rc.customerId === userId) ||
    (rc.customerEmail && email && rc.customerEmail === email) ||
    (rc.customerPhone && phone && rc.customerPhone === phone),
  );
}

/** null = eligible; otherwise why not. */
export function gateCandidate(
  candidate: Candidate,
  input: EngineInput,
): DiscountRejectReason | null {
  const p = candidate.promotion;
  const rc = candidate.redeemCode ?? null;
  if (!p.active) return "INACTIVE";
  if (rc && rc.status !== "active") return "NOT_FOUND";
  if (p.startsAt && p.startsAt > input.now) return "NOT_STARTED";
  if (p.endsAt && p.endsAt < input.now) return "EXPIRED";
  if (rc) {
    if (rc.expiresAt && rc.expiresAt <= input.now) return "CODE_EXPIRED";
    if (bindingMatches(rc, input.customer) === false) return "NOT_YOUR_CODE";
  }
  if (p.minSubtotalSatang != null && goodsSubtotal(input) < p.minSubtotalSatang)
    return "SUBTOTAL_TOO_LOW";
  if (p.maxRedemptions != null && candidate.usage.total >= p.maxRedemptions)
    return "MAX_REDEMPTIONS_HIT";
  if (
    rc?.maxUses != null &&
    candidate.usage.perCode != null &&
    candidate.usage.perCode >= rc.maxUses
  )
    return "MAX_REDEMPTIONS_HIT";
  if (
    p.maxPerCustomer != null &&
    candidate.usage.perCustomer != null &&
    candidate.usage.perCustomer >= p.maxPerCustomer
  )
    return "MAX_PER_CUSTOMER_HIT";
  return null;
}
