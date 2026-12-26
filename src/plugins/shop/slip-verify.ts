/**
 * Transfer-slip verification providers (EasySlip, Thunder, SlipOK).
 *
 * A Thai bank slip carries a small QR (`<bank>:<transRef>`). A slip
 * provider looks that transaction up with the banks and answers what
 * really happened: amount, time, and the receiving account as the bank
 * printed it (masked). This module only asks; it never decides that an
 * order is paid.
 *
 * ## Adapter seam
 *
 * Each provider is a `SlipVerifier` with one method, `lookup(payload)`,
 * that returns the FACTS (or "not found" / "unavailable"). The verdict is
 * ours, in the pure `judgeSlip`, so the three providers cannot disagree
 * on policy and tests can drive every rule without a network.
 *
 *   - EasySlip v2 / Thunder v2 (same API): POST {base}/verify/bank,
 *     `Authorization: Bearer KEY`, JSON `{ payload, checkDuplicate }`.
 *   - SlipOK: POST https://api.slipok.com/api/line/apikey/{branchId},
 *     `x-authorization: KEY`, JSON `{ data: payload, log }`.
 *
 * Both are called with the provider's own duplicate memory switched OFF
 * (`checkDuplicate:false`, `log:false`): if a payment fails and the
 * customer sends the same slip again, a provider-side "repeat" would lock
 * out money they really paid. Reuse is blocked by OUR duplicate check on
 * the transaction ref instead (case- and bank-code-independent, see
 * slip-service.server.ts), and a confirmation only counts when the
 * provider's ref is the one the slip's QR names (`assessSlip`).
 *
 * ## Never throws
 *
 * Quota, outage, timeout (8 s), an unexpected body: all come back as
 * `unavailable`, and the caller queues the slip for staff. A third party
 * being down never rejects a customer's payment.
 *
 * The provider's raw answer holds the payer's name and account. Only the
 * fields in `SlipFacts` leave this module; nothing else is stored.
 */

export const SLIP_PROVIDERS = ["easyslip", "thunder", "slipok"] as const;
export type SlipProviderName = (typeof SLIP_PROVIDERS)[number];

export function isSlipProvider(v: unknown): v is SlipProviderName {
  return (
    typeof v === "string" && (SLIP_PROVIDERS as readonly string[]).includes(v)
  );
}

/** What a provider found about one transfer. Integer satang. */
export interface SlipFacts {
  transRef: string | null;
  amountSatang: number | null;
  at: Date | null;
  /** Receiving PromptPay proxy as the bank printed it, e.g. "08xxxxxxxx89". */
  receiverProxy: string | null;
  /** The provider says it has seen this slip before. */
  duplicate: boolean;
}

export type SlipLookup =
  | { status: "found"; facts: SlipFacts }
  | { status: "not_found" }
  | { status: "duplicate"; facts: SlipFacts | null }
  | { status: "unavailable"; detail: string };

/** One slip provider. Implementations never throw. */
export interface SlipVerifier {
  readonly name: SlipProviderName;
  lookup(payload: string): Promise<SlipLookup>;
}

export type SlipVerifierConfig = {
  provider: SlipProviderName;
  apiKey: string;
  /** SlipOK only: the branch id in the endpoint path. */
  branchId?: string | null;
};

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

const TIMEOUT_MS = 8000;
const EASYSLIP_BASE = "https://api.easyslip.com/v2";
const THUNDER_BASE = "https://api.thunder.in.th/v2";
const SLIPOK_BASE = "https://api.slipok.com/api/line/apikey";

const num = (v: unknown): number | null => {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() && Number.isFinite(Number(v))) {
    return Number(v);
  }
  return null;
};

/** Baht as the provider reports it (185.5) → integer satang (18550). */
function toSatang(v: unknown): number | null {
  const n = num(v);
  if (n === null || n < 0) return null;
  return Math.round(n * 100);
}

const str = (v: unknown, max = 64): string | null =>
  typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null;

const validDate = (d: Date | null): Date | null =>
  d && !Number.isNaN(d.getTime()) ? d : null;

/** Pure: facts from an EasySlip / Thunder v2 success body. */
export function factsFromEasySlip(body: unknown): SlipFacts | null {
  const b = body as {
    success?: unknown;
    data?: {
      isDuplicate?: unknown;
      rawSlip?: {
        transRef?: unknown;
        date?: unknown;
        amount?: { amount?: unknown };
        receiver?: { account?: { proxy?: { account?: unknown } } };
      };
    };
  } | null;
  const raw = b?.data?.rawSlip;
  if (!b?.success || !raw) return null;
  return {
    transRef: str(raw.transRef),
    amountSatang: toSatang(raw.amount?.amount),
    at: validDate(typeof raw.date === "string" ? new Date(raw.date) : null),
    receiverProxy: str(raw.receiver?.account?.proxy?.account),
    duplicate: b.data?.isDuplicate === true,
  };
}

/**
 * Pure: facts from a SlipOK body. `transDate` yyyyMMdd + `transTime`
 * HH:mm:ss are Bangkok time (UTC+7), unless a `transTimestamp` is given.
 */
export function factsFromSlipOk(body: unknown): SlipFacts | null {
  const b = body as {
    success?: unknown;
    data?: {
      transRef?: unknown;
      amount?: unknown;
      transTimestamp?: unknown;
      transDate?: unknown;
      transTime?: unknown;
      receiver?: { proxy?: { value?: unknown } };
    };
  } | null;
  const d = b?.data;
  if (!b?.success || !d) return null;
  let at: Date | null = null;
  if (typeof d.transTimestamp === "string") at = new Date(d.transTimestamp);
  else if (
    typeof d.transDate === "string" &&
    /^\d{8}$/.test(d.transDate) &&
    typeof d.transTime === "string" &&
    /^\d{2}:\d{2}:\d{2}$/.test(d.transTime)
  ) {
    const s = d.transDate;
    at = new Date(
      `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}T${d.transTime}+07:00`,
    );
  }
  return {
    transRef: str(d.transRef),
    amountSatang: toSatang(d.amount),
    at: validDate(at),
    receiverProxy: str(d.receiver?.proxy?.value),
    duplicate: false,
  };
}

async function postJson(
  fetchImpl: FetchLike,
  url: string,
  headers: Record<string, string>,
  body: unknown,
): Promise<{ status: number; body: unknown } | { error: string }> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const res = await fetchImpl(url, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: ctl.signal,
    });
    const parsed: unknown = await res.json().catch(() => null);
    return { status: res.status, body: parsed };
  } catch (e) {
    return {
      error: (e as Error)?.name === "AbortError" ? "timeout" : "network error",
    };
  } finally {
    clearTimeout(timer);
  }
}

/** EasySlip v2 and Thunder v2 share one API on different hosts. */
export class EasySlipVerifier implements SlipVerifier {
  constructor(
    readonly name: "easyslip" | "thunder",
    private readonly apiKey: string,
    private readonly fetchImpl: FetchLike = (u, i) => fetch(u, i),
  ) {}

  async lookup(payload: string): Promise<SlipLookup> {
    const base = this.name === "thunder" ? THUNDER_BASE : EASYSLIP_BASE;
    const res = await postJson(
      this.fetchImpl,
      `${base}/verify/bank`,
      { authorization: `Bearer ${this.apiKey}` },
      { payload, checkDuplicate: false },
    );
    if ("error" in res) {
      return { status: "unavailable", detail: `${this.name} ${res.error}` };
    }
    const b = res.body as { success?: unknown; error?: { code?: unknown } };
    if (res.status >= 200 && res.status < 300 && b?.success) {
      const facts = factsFromEasySlip(res.body);
      if (!facts) {
        return {
          status: "unavailable",
          detail: `${this.name} unexpected response`,
        };
      }
      return facts.duplicate
        ? { status: "duplicate", facts }
        : { status: "found", facts };
    }
    const code = String(b?.error?.code ?? res.status);
    if (code === "SLIP_NOT_FOUND") return { status: "not_found" };
    return { status: "unavailable", detail: `${this.name} ${code}` };
  }
}

export class SlipOkVerifier implements SlipVerifier {
  readonly name = "slipok" as const;

  constructor(
    private readonly apiKey: string,
    private readonly branchId: string,
    private readonly fetchImpl: FetchLike = (u, i) => fetch(u, i),
  ) {}

  async lookup(payload: string): Promise<SlipLookup> {
    const res = await postJson(
      this.fetchImpl,
      `${SLIPOK_BASE}/${encodeURIComponent(this.branchId)}`,
      { "x-authorization": this.apiKey },
      { data: payload, log: false },
    );
    if ("error" in res) {
      return { status: "unavailable", detail: `slipok ${res.error}` };
    }
    const b = res.body as {
      success?: unknown;
      code?: unknown;
      message?: unknown;
      data?: unknown;
    } | null;
    if (res.status >= 200 && res.status < 300 && b?.success) {
      const facts = factsFromSlipOk(res.body);
      return facts
        ? { status: "found", facts }
        : { status: "unavailable", detail: "slipok unexpected response" };
    }
    const code = Number(b?.code);
    // 1012: a repeat slip. 1007/1008/1011: no such transfer / bad QR.
    if (code === 1012) {
      return {
        status: "duplicate",
        facts: factsFromSlipOk({ success: true, data: b?.data }),
      };
    }
    if (code === 1007 || code === 1008 || code === 1011) {
      return { status: "not_found" };
    }
    return {
      status: "unavailable",
      detail: `slipok ${code || res.status}`,
    };
  }
}

/** The configured verifier, or null when slip verification is not set up. */
export function createSlipVerifier(
  cfg: Partial<SlipVerifierConfig> | null | undefined,
  fetchImpl?: FetchLike,
): SlipVerifier | null {
  if (!cfg || !isSlipProvider(cfg.provider) || !cfg.apiKey?.trim()) {
    return null;
  }
  const key = cfg.apiKey.trim();
  if (cfg.provider === "slipok") {
    const branch = cfg.branchId?.trim();
    return branch ? new SlipOkVerifier(key, branch, fetchImpl) : null;
  }
  return new EasySlipVerifier(cfg.provider, key, fetchImpl);
}

// ─── Judging (pure) ─────────────────────────────────────────

/**
 * Does a MASKED receiver ("08xxxxxxxx89", "081xxx5689") agree with the
 * shop's PromptPay ID? Banks do not keep the length when masking, so the
 * visible LEADING digits must start the shop's number and the visible
 * TRAILING digits must end it. No visible digits → cannot tell → true
 * (the caller then treats the receiver as unchecked, never as checked).
 */
export function maskedMatches(
  masked: string | null,
  shopId: string | null,
): boolean {
  if (!masked || !shopId) return true;
  const shop = shopId
    .replace(/\D/g, "")
    .replace(/^0066/, "0")
    .replace(/^66(?=\d{9}$)/, "0");
  const m = masked.replace(/[^0-9xX*]/g, "");
  if (!/\d/.test(m)) return true;
  const head = /^\d*/.exec(m)![0];
  const tail = /\d*$/.exec(m)![0];
  if (head.length === m.length) return m === shop; // nothing masked
  return shop.startsWith(head) && shop.endsWith(tail);
}

export type SlipRejectReason =
  | "amount_short"
  | "amount_over"
  | "receiver"
  | "old"
  | "future"
  | "duplicate"
  | "not_found";

export type SlipVerdict =
  /** receiverChecked=false: real money, but whose account it reached is hidden. */
  | { status: "verified"; facts: SlipFacts; receiverChecked: boolean }
  | {
      status: "rejected";
      reason: SlipRejectReason;
      facts: SlipFacts | null;
    }
  | { status: "unavailable"; detail: string };

/** Oldest slip a provider may confirm against an order. */
export const SLIP_MAX_AGE_HOURS = 72;
/** Clock skew allowed for a slip time in the future. */
const FUTURE_SKEW_MS = 10 * 60 * 1000;

/**
 * Pure: our verdict from the provider's facts. The amount must EQUAL
 * what is due: short is refused, and so is over (an overpayment needs a
 * person to decide what happens to the difference).
 */
export function judgeSlip(
  facts: SlipFacts,
  opts: {
    dueSatang: number;
    shopPromptpayId: string | null;
    now?: Date;
    maxAgeHours?: number;
  },
): SlipVerdict {
  const now = opts.now ?? new Date();
  if (facts.duplicate)
    return { status: "rejected", reason: "duplicate", facts };
  if (facts.amountSatang === null || facts.amountSatang < opts.dueSatang) {
    return { status: "rejected", reason: "amount_short", facts };
  }
  if (facts.amountSatang > opts.dueSatang) {
    return { status: "rejected", reason: "amount_over", facts };
  }
  if (!maskedMatches(facts.receiverProxy, opts.shopPromptpayId)) {
    return { status: "rejected", reason: "receiver", facts };
  }
  if (facts.at) {
    const age = now.getTime() - facts.at.getTime();
    if (age > (opts.maxAgeHours ?? SLIP_MAX_AGE_HOURS) * 3_600_000) {
      return { status: "rejected", reason: "old", facts };
    }
    if (age < -FUTURE_SKEW_MS) {
      return { status: "rejected", reason: "future", facts };
    }
  }
  const receiverChecked =
    !!opts.shopPromptpayId &&
    !!facts.receiverProxy &&
    /\d/.test(facts.receiverProxy);
  return { status: "verified", facts, receiverChecked };
}

/** Ask the provider, then judge. Never throws. */
export async function verifySlip(
  verifier: SlipVerifier,
  payload: string,
  opts: {
    dueSatang: number;
    shopPromptpayId: string | null;
    now?: Date;
    maxAgeHours?: number;
  },
): Promise<SlipVerdict> {
  let found: SlipLookup;
  try {
    found = await verifier.lookup(payload);
  } catch {
    // Implementations never throw; a bug in one must still not reject.
    return { status: "unavailable", detail: `${verifier.name} error` };
  }
  switch (found.status) {
    case "found":
      return judgeSlip(found.facts, opts);
    case "duplicate":
      return { status: "rejected", reason: "duplicate", facts: found.facts };
    case "not_found":
      return { status: "rejected", reason: "not_found", facts: null };
    default:
      return { status: "unavailable", detail: found.detail.slice(0, 500) };
  }
}
