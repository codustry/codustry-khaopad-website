/**
 * Payment provider interface + registry.
 *
 * Providers are added to `providers` map at boot (see index.ts). v3.2
 * ships BeamCheckout only; #61 adds Stripe + Omise. Interface is
 * intentionally minimal — anything beyond create/refund/verify-webhook
 * goes into provider-specific extensions callers can dispatch by
 * `provider.name`.
 *
 * Money is always in the smallest unit: satang for THB, cents for USD.
 * Providers translate internally. The `Satang` type is not enforced
 * on the interface because a provider may charge in USD/JPY etc.
 * (call sites in v3.2 always pass Satang — enforcement stays there.)
 */
import type { Satang } from "./money";

export type ChargeInput = {
  /** Store-side reference. Providers store this as their `metadata.orderId`. */
  orderId: string;
  /**
   * Human-facing order number (e.g. "KP-2026-000123"). Providers that
   * echo a reference in webhooks (Beam's `order.referenceId`) send THIS
   * so the webhook can be joined back to the order before a charge id
   * exists (#151). Optional for compatibility; Beam falls back to
   * `metadata.orderNumber` then `orderId` when absent.
   */
  orderNumber?: string;
  /** Human-readable — printed on customer's statement / receipt. */
  description: string;
  amount: Satang | number;
  currency: string; // ISO 4217, e.g. "THB"
  /** Customer email — required by most providers for receipts. */
  customerEmail: string;
  /** Return URL after payment (BeamCheckout, Stripe Checkout, etc.). */
  returnUrl: string;
  /** Optional metadata forwarded to provider (surfaces on their dashboard). */
  metadata?: Record<string, string>;
  /**
   * Distinguishes a deliberate NEW charge for the same order (a fresh
   * QR after the last expired, a "complete payment" retry) from a
   * double-submit of the same one. Folded into the idempotency key, so
   * a repeat with the same `attempt` still dedupes. Absent = first try.
   * Short opaque token: callers validate `^[A-Za-z0-9-]{1,40}$`.
   */
  attempt?: string;
};

export type ChargeResult =
  | {
      ok: true;
      /** Provider-native charge id (Beam chargeId, Stripe pi_..., etc.). */
      providerChargeId: string;
      /** URL to redirect the customer to for payment. */
      paymentUrl?: string;
      /** Extra provider-specific fields for the storefront (QR code URL, etc.). */
      extra?: Record<string, unknown>;
    }
  | {
      ok: false;
      /** Machine code — 'INVALID_AMOUNT', 'PROVIDER_DOWN', 'CARD_DECLINED', etc. */
      code: string;
      message: string;
    };

/**
 * Result of an OPTIONAL in-page QR charge (#156). Unlike ChargeResult
 * there is no redirect URL — the storefront renders `qrImage` inline
 * and polls the order status until the provider's webhook flips it.
 */
export type QrChargeResult =
  | {
      ok: true;
      /** Provider-native charge id — persisted on the order like createCharge's. */
      providerChargeId: string;
      /** Self-contained `data:` URI (e.g. `data:image/png;base64,…`) for an <img>. */
      qrImage: string;
      /** ISO timestamp after which the QR can no longer be paid, when known. */
      qrExpiresAt?: string;
    }
  | { ok: false; code: string; message: string };

/**
 * A charge's live state as the PROVIDER reports it — used to confirm a
 * payment when its webhook is late or never arrives. `failed` covers
 * expired and cancelled charges too: that charge can no longer be paid.
 */
export type ChargeStatusResult =
  | {
      ok: true;
      status: "succeeded" | "failed" | "pending";
      /** Charged amount in the provider's minor unit, when reported. */
      amount?: number;
      /** The reference the charge was created with, when echoed. */
      referenceId?: string;
      /**
       * The settled charge's id when the lookup started from something
       * else (a payment link). Refunds need a real charge id.
       */
      chargeId?: string;
      /**
       * What the id turned out to be, when the provider can tell: a
       * charge, or a payment link (whose settled charge is `chargeId`).
       */
      kind?: "charge" | "link";
    }
  | { ok: false; code: string; message: string };

export type RefundInput = {
  providerChargeId: string;
  amount: Satang | number;
  currency: string;
  reason?: string;
  /**
   * Dedupe key forwarded to the provider (Stripe `Idempotency-Key`, Beam
   * `X-Beam-Idempotency-Key`): a resubmitted refund with the same key
   * returns the original refund instead of moving money twice. The admin
   * action passes its per-form nonce.
   */
  idempotencyKey?: string;
};

export type RefundResult =
  | { ok: true; providerRefundId: string }
  | { ok: false; code: string; message: string };

export type WebhookVerifyResult =
  | {
      ok: true;
      eventType: string;
      /**
       * Provider-native charge id from the event. May be EMPTY ("") for
       * events that precede a charge (e.g. Beam payment-link lifecycle)
       * — callers should fall back to `referenceId` (#151).
       */
      providerChargeId: string;
      /**
       * Merchant-supplied reference echoed by the provider — for Beam
       * this is the order number sent as `order.referenceId` at
       * payment-link creation. The only join key available before a
       * charge exists (#151).
       */
      referenceId?: string;
      /** 'succeeded' | 'failed' | 'refunded' | 'pending' — normalized status. */
      status: "succeeded" | "failed" | "refunded" | "pending";
      /** Amount at the event moment (for partial refunds this may differ from original charge). */
      amount?: number;
      /**
       * ISO currency of `amount` as the provider reported it (e.g.
       * "THB", any case), when the event carries one. Settlement
       * refuses an event whose currency differs from the order's.
       */
      currency?: string;
      /**
       * Provider-native refund id, present on refund lifecycle events
       * (Beam `refund.succeeded`/`refund.failed` carry `refundId`,
       * Stripe refund events carry `re_...`). The webhook route keys
       * refund idempotency on it — one ledger row per provider refund,
       * regardless of retries.
       */
      providerRefundId?: string;
      raw: unknown;
    }
  | { ok: false; code: string; message: string };

export interface PaymentProvider {
  readonly name: string;

  /**
   * OPTIONAL capability declaration consumed by callers that must
   * validate BEFORE hitting the provider (the admin refund action).
   *
   * `partialRefunds`:
   *   - `true`  — partial refunds always accepted (Stripe).
   *   - `false` — never accepted; the admin action refuses a partial
   *     amount up front instead of round-tripping a guaranteed 4xx.
   *   - absent  — unknown or METHOD-DEPENDENT (Beam: card charges may
   *     be partially refunded, PromptPay/e-wallet must be refunded in
   *     full — https://docs.beamcheckout.com/refunds/refunds-api). The
   *     caller lets the attempt through and surfaces the provider's
   *     rejection verbatim; it must never silently full-refund.
   */
  readonly capabilities?: { partialRefunds: boolean };

  createCharge(input: ChargeInput): Promise<ChargeResult>;

  /**
   * OPTIONAL — create a direct charge that returns an in-page QR
   * (PromptPay for Thai providers, #156) instead of a hosted payment
   * URL. Callers duck-type: if the method is absent, or it returns
   * `ok: false`, or it throws, they MUST fall back to `createCharge`'s
   * hosted-link flow — a QR failure must never strand the customer.
   */
  createQrCharge?(input: ChargeInput): Promise<QrChargeResult>;

  /**
   * OPTIONAL — read a charge's current state from the provider, so a
   * pending order can settle without waiting on the webhook. Never
   * throws.
   */
  getChargeStatus?(providerChargeId: string): Promise<ChargeStatusResult>;

  refund(input: RefundInput): Promise<RefundResult>;

  /**
   * Verify a webhook signature and normalize the event.
   * `signature` comes from the provider's header (Beam uses
   * `X-Beam-Signature`, Stripe uses `Stripe-Signature`, etc.).
   * `eventName` is for providers that carry the event name in a
   * separate request header rather than the body (Beam's
   * `X-Beam-Event`, #151) — the route reads it and passes it through.
   */
  verifyWebhook(
    rawBody: string,
    signature: string,
    eventName?: string,
  ): WebhookVerifyResult | Promise<WebhookVerifyResult>;
}

// ─── Registry ───────────────────────────────────────────────

const registeredProviders = new Map<string, PaymentProvider>();

/**
 * Register a payment provider at boot. Idempotent — a second call
 * with the same name overwrites (useful for tests). Providers are
 * only instantiated once, at the shop plugin's module load.
 */
export function registerPaymentProvider(provider: PaymentProvider): void {
  registeredProviders.set(provider.name, provider);
}

export function getPaymentProvider(name: string): PaymentProvider | null {
  return registeredProviders.get(name) ?? null;
}

export function listPaymentProviders(): PaymentProvider[] {
  return Array.from(registeredProviders.values());
}
