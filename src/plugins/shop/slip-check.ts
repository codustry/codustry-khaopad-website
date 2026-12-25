/**
 * Transfer-slip assessment: the pure rules shared by the server (which
 * decides) and the admin queue (which explains). No I/O here.
 *
 * A slip never confirms money on its own. An order is paid from a slip
 * only when
 *   - the provider confirmed the transfer, the amount EQUALS the order
 *     total, the receiving account matches the shop's PromptPay, the date
 *     fits, and the owner switched auto-approve on — "approved via
 *     provider"; or
 *   - staff looked at the slip and approved it.
 * A transaction ref already used on any order (a live check or a payment)
 * is a hard block: stored as `duplicate`, never approvable.
 */
import type { SlipCheckStatus, SlipProviderStatus } from "./schema-cart";
import type { SlipRejectReason, SlipVerdict } from "./slip-verify";

/** Each line of the check, as staff see it. `unknown` = could not be checked. */
export interface SlipChecks {
  qr: "read" | "unreadable";
  duplicate: "clear" | "used" | "provider" | "unknown";
  amount: "ok" | "short" | "over" | "unknown";
  date: "ok" | "before_order" | "old" | "future" | "unknown";
  receiver: "ok" | "mismatch" | "unknown";
  /** The provider's bank lookup found no such transfer. */
  found?: false;
}

/** Clock skew allowed between the order's time and the slip's. */
export const SLIP_BEFORE_ORDER_GRACE_MS = 60 * 60 * 1000;

export interface SlipAssessment {
  /** `approved` here means "the provider confirmed everything". */
  status: Exclude<SlipCheckStatus, "rejected">;
  checks: SlipChecks;
  providerStatus: SlipProviderStatus;
  providerNote: string | null;
  slipAmountSatang: number | null;
  slipAt: Date | null;
  receiverProxy: string | null;
}

/** The provider's answer, or why there was none. */
export type ProviderAnswer =
  | { kind: "not_configured" }
  | { kind: "skipped" }
  | { kind: "verdict"; verdict: SlipVerdict };

const REASON_TO_CHECK: Record<SlipRejectReason, (c: SlipChecks) => void> = {
  amount_short: (c) => (c.amount = "short"),
  amount_over: (c) => (c.amount = "over"),
  receiver: (c) => (c.receiver = "mismatch"),
  old: (c) => (c.date = "old"),
  future: (c) => (c.date = "future"),
  duplicate: (c) => (c.duplicate = "provider"),
  not_found: (c) => (c.found = false),
};

/** Same transaction ref, ignoring case and surrounding space. */
export function sameTransRef(
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  const x = (a ?? "").trim().toUpperCase();
  return !!x && x === (b ?? "").trim().toUpperCase();
}

/**
 * Pure: the outcome of one slip against one order.
 *   our duplicate (ref used before)            → duplicate (hard block)
 *   provider verified a DIFFERENT ref than the
 *   slip's QR names (or none)                   → needs_review
 *   provider verified, receiver seen, date ok   → approved
 *   provider verified, receiver hidden          → needs_review
 *   provider rejected / slip before the order   → mismatch (staff may still
 *                                                 approve, with a note)
 *   no provider / provider down / no QR         → needs_review
 * A provider-side "seen before" is a mismatch, not a hard block: our own
 * index is the authority on reuse (see slip-verify.ts).
 */
export function assessSlip(input: {
  qrRead: boolean;
  /**
   * The transaction ref read from the slip's QR (the browser decodes it,
   * so it is client input). Our duplicate check keys on it, so a provider
   * confirmation only counts when the provider looked up this same ref.
   */
  qrTransRef: string | null;
  duplicate: boolean;
  provider: ProviderAnswer;
  orderPlacedAt: Date | null;
}): SlipAssessment {
  const { provider } = input;
  const checks: SlipChecks = {
    qr: input.qrRead ? "read" : "unreadable",
    duplicate: input.duplicate ? "used" : input.qrRead ? "clear" : "unknown",
    amount: "unknown",
    date: "unknown",
    receiver: "unknown",
  };
  const verdict = provider.kind === "verdict" ? provider.verdict : null;
  const facts =
    verdict && verdict.status !== "unavailable" ? verdict.facts : null;
  const base = {
    slipAmountSatang: facts?.amountSatang ?? null,
    slipAt: facts?.at ?? null,
    receiverProxy: facts?.receiverProxy ?? null,
  };
  const providerStatus: SlipProviderStatus =
    provider.kind !== "verdict"
      ? provider.kind
      : verdict!.status === "verified"
        ? "verified"
        : verdict!.status === "rejected"
          ? "rejected"
          : "unavailable";

  if (input.duplicate) {
    return {
      status: "duplicate",
      checks,
      providerStatus,
      providerNote: null,
      ...base,
    };
  }

  if (verdict?.status === "verified") {
    checks.amount = "ok"; // judgeSlip verifies only an exact amount
    checks.receiver = verdict.receiverChecked ? "ok" : "unknown";
    checks.date = "ok";
    if (
      verdict.facts.at &&
      input.orderPlacedAt &&
      verdict.facts.at.getTime() <
        input.orderPlacedAt.getTime() - SLIP_BEFORE_ORDER_GRACE_MS
    ) {
      checks.date = "before_order";
    }
    // The provider's transfer must be the one our duplicate check keyed
    // on; otherwise an edited QR could pass as a new slip and pay twice.
    const refBound = sameTransRef(verdict.facts.transRef, input.qrTransRef);
    const status =
      checks.date !== "ok"
        ? "mismatch"
        : !refBound
          ? "needs_review"
          : verdict.receiverChecked
            ? "approved"
            : "needs_review";
    return {
      status,
      checks,
      providerStatus,
      providerNote: refBound ? null : "ref_mismatch",
      ...base,
    };
  }

  if (verdict?.status === "rejected") {
    REASON_TO_CHECK[verdict.reason](checks);
    return {
      status: "mismatch",
      checks,
      providerStatus,
      providerNote: verdict.reason,
      ...base,
    };
  }

  return {
    status: "needs_review",
    checks,
    providerStatus,
    providerNote:
      verdict?.status === "unavailable" ? verdict.detail.slice(0, 500) : null,
    ...base,
  };
}

/** Can staff approve a check in this status? (`mismatch` needs a note.) */
export function approvable(status: string): boolean {
  return status === "needs_review" || status === "mismatch";
}

/** Can staff reject it? (A duplicate can be rejected to clear the queue.) */
export function rejectable(status: string): boolean {
  return (
    status === "needs_review" || status === "mismatch" || status === "duplicate"
  );
}

/** Statuses still waiting for staff. */
export const OPEN_SLIP_STATUSES = ["needs_review", "mismatch", "duplicate"];

/** Sending banks on Thai slip QRs (BOT 3-digit codes). Data, not UI copy. */
export const SLIP_BANKS: Record<string, string> = {
  "002": "Bangkok Bank",
  "004": "KBank",
  "006": "Krungthai",
  "011": "ttb",
  "014": "SCB",
  "022": "CIMB",
  "024": "UOB",
  "025": "Krungsri",
  "030": "GSB",
  "033": "GH Bank",
  "034": "BAAC",
  "069": "Kiatnakin Phatra",
  "073": "LH Bank",
};

/** "014:0123ABC" → "SCB · 0123ABC". */
export function slipRefLabel(ref: string | null | undefined): string | null {
  if (!ref) return null;
  const [bank, tx] = ref.split(":");
  return tx ? `${SLIP_BANKS[bank] ?? bank} · ${tx}` : ref;
}

/** Parse the stored checks JSON; a corrupt value reads as all-unknown. */
export function parseChecks(raw: string | null | undefined): SlipChecks {
  const fallback: SlipChecks = {
    qr: "unreadable",
    duplicate: "unknown",
    amount: "unknown",
    date: "unknown",
    receiver: "unknown",
  };
  try {
    const v = JSON.parse(raw ?? "{}") as Partial<SlipChecks>;
    return { ...fallback, ...v };
  } catch {
    return fallback;
  }
}

/** Ledger reference for a payment made from a slip (unique, see 0060). */
export function slipLedgerRef(transRef: string): string {
  return `slip:${transRef}`;
}
