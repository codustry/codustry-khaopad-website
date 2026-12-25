/**
 * Direct PromptPay transfer: the shop's own PromptPay QR, no gateway and
 * no gateway fee.
 *
 * ## Money rule
 *
 * Nothing here can mark an order paid. The customer scans a QR that pays
 * the merchant's PromptPay ID straight from their bank app; no gateway
 * tells us the money arrived. The order stays `pending` until staff check
 * their bank and press "Record payment" on the admin order page, which
 * writes a manual ledger row and settles through `markPaid` like any
 * other payment. There is no webhook and no status lookup, so the
 * reconcile sweep never touches these orders.
 *
 * ## Refunds
 *
 * Money goes back by bank transfer, outside Khao Pad. `refund()` records
 * that the operator did it ("offline" refund id) so the order's refund
 * ledger stays right; it never sends money.
 */
import { renderSVG } from "uqr";
import { promptpayPayload, promptpayTarget } from "./promptpay";
import type {
  ChargeInput,
  ChargeResult,
  PaymentProvider,
  QrChargeResult,
  RefundInput,
  RefundResult,
  WebhookVerifyResult,
} from "./payment";

/** Provider name stored on orders paid this way. */
export const PROMPTPAY_DIRECT = "promptpay_direct";
/** Provider name of a payment staff recorded by hand. */
export const MANUAL_PROVIDER = "manual";

/** site_settings key (JSON). */
export const PROMPTPAY_DIRECT_SETTINGS_KEY = "shop.payments.promptpayDirect";

export const DEFAULT_HOLD_HOURS = 24;
export const MAX_HOLD_HOURS = 48;

export type PromptpayDirectSettings = {
  enabled: boolean;
  /** What the owner typed: a mobile number, 13-digit ID or e-wallet ID. */
  promptpayId: string;
  /** Account name shown next to the QR, so the buyer can check it. */
  accountName: string;
  /** How long stock stays held for an unpaid direct-transfer order. */
  holdHours: number;
};

export const EMPTY_PROMPTPAY_DIRECT: PromptpayDirectSettings = {
  enabled: false,
  promptpayId: "",
  accountName: "",
  holdHours: DEFAULT_HOLD_HOURS,
};

/** Normalise whatever is stored (or posted). Never throws. */
export function parsePromptpayDirectSettings(
  raw: unknown,
): PromptpayDirectSettings {
  let value = raw;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return { ...EMPTY_PROMPTPAY_DIRECT };
    }
  }
  if (!value || typeof value !== "object") {
    return { ...EMPTY_PROMPTPAY_DIRECT };
  }
  const v = value as Record<string, unknown>;
  const hours = Number(v.holdHours);
  return {
    enabled: v.enabled === true,
    promptpayId: typeof v.promptpayId === "string" ? v.promptpayId.trim() : "",
    accountName:
      typeof v.accountName === "string"
        ? v.accountName.trim().slice(0, 80)
        : "",
    holdHours:
      Number.isInteger(hours) && hours >= 1 && hours <= MAX_HOLD_HOURS
        ? hours
        : DEFAULT_HOLD_HOURS,
  };
}

/** Why the settings cannot take payments; null when they can. */
export function promptpayDirectProblem(
  s: PromptpayDirectSettings,
): "disabled" | "invalid_id" | "missing_name" | null {
  if (!s.enabled) return "disabled";
  if (!promptpayTarget(s.promptpayId)) return "invalid_id";
  if (!s.accountName) return "missing_name";
  return null;
}

/** The order's QR payload: exact amount, one-time (tag 01 = 12). */
export function promptpayDirectPayload(
  s: Pick<PromptpayDirectSettings, "promptpayId">,
  amountSatang: number,
): string | null {
  if (!Number.isInteger(amountSatang) || amountSatang <= 0) return null;
  const target = promptpayTarget(s.promptpayId);
  return target ? promptpayPayload(target, amountSatang) : null;
}

/** QR image as an SVG data URL (pure JS, safe on Workers). */
export function qrSvgDataUrl(payload: string): string {
  const svg = renderSVG(payload, { ecc: "M", border: 2, pixelSize: 8 });
  return `data:image/svg+xml;base64,${btoa(svg)}`;
}

/** Everything the storefront shows for a direct-transfer order. */
export type PromptpayDirectQr = {
  image: string;
  payload: string;
  accountName: string;
  amountSatang: number;
};

export function promptpayDirectQr(
  s: PromptpayDirectSettings,
  amountSatang: number,
): PromptpayDirectQr | null {
  const payload = promptpayDirectPayload(s, amountSatang);
  if (!payload) return null;
  return {
    image: qrSvgDataUrl(payload),
    payload,
    accountName: s.accountName,
    amountSatang,
  };
}

/** The attempt reference for an order: stable, so retries reuse one row. */
export function promptpayDirectRef(orderNumber: string): string {
  return `ppd_${orderNumber}`;
}

export const offlineRefund = (input: RefundInput): RefundResult => {
  // The admin refund form always sends a key; without one there is
  // nothing stable to dedupe a replay on, so refuse.
  if (!input.idempotencyKey) {
    return {
      ok: false,
      code: "IDEMPOTENCY_KEY_REQUIRED",
      message: "An offline refund needs an idempotency key",
    };
  }
  return { ok: true, providerRefundId: `offline:${input.idempotencyKey}` };
};

export const noWebhooks = (): WebhookVerifyResult => ({
  ok: false,
  code: "NO_WEBHOOKS",
  message: "This payment method has no webhooks",
});

/**
 * `promptpay_direct`: shows the shop's own QR. Settings may be disabled
 * later; refunds of existing orders must still work, so the provider is
 * built regardless and only `createQrCharge` checks readiness.
 */
export class PromptpayDirectProvider implements PaymentProvider {
  readonly name = PROMPTPAY_DIRECT;
  readonly capabilities = { partialRefunds: true };

  constructor(private readonly settings: PromptpayDirectSettings) {}

  /** How long to hold stock for an unpaid order (the owner's setting). */
  get holdMs(): number {
    return this.settings.holdHours * 60 * 60 * 1000;
  }

  /** Shown next to the QR so the buyer can check who they are paying. */
  get accountName(): string {
    return this.settings.accountName;
  }

  async createCharge(): Promise<ChargeResult> {
    return {
      ok: false,
      code: "NO_HOSTED_PAGE",
      message: "Direct PromptPay has no hosted payment page",
    };
  }

  async createQrCharge(input: ChargeInput): Promise<QrChargeResult> {
    const problem = promptpayDirectProblem(this.settings);
    if (problem) {
      return {
        ok: false,
        code: "PROMPTPAY_DIRECT_UNAVAILABLE",
        message: `Direct PromptPay is not available (${problem})`,
      };
    }
    if (input.currency.toUpperCase() !== "THB") {
      return {
        ok: false,
        code: "CURRENCY_UNSUPPORTED",
        message: "PromptPay pays in THB only",
      };
    }
    const qr = promptpayDirectQr(this.settings, Number(input.amount));
    if (!qr) {
      return {
        ok: false,
        code: "INVALID_AMOUNT",
        message: "The amount must be a positive whole number of satang",
      };
    }
    return {
      ok: true,
      providerChargeId: promptpayDirectRef(input.orderNumber ?? input.orderId),
      qrImage: qr.image,
    };
  }

  async refund(input: RefundInput): Promise<RefundResult> {
    return offlineRefund(input);
  }

  verifyWebhook(): WebhookVerifyResult {
    return noWebhooks();
  }
}

/** `manual`: a payment staff recorded (bank transfer, cash, other). */
export class ManualPaymentProvider implements PaymentProvider {
  readonly name = MANUAL_PROVIDER;
  readonly capabilities = { partialRefunds: true };

  async createCharge(): Promise<ChargeResult> {
    return {
      ok: false,
      code: "MANUAL_ONLY",
      message: "Manual payments are recorded by staff",
    };
  }

  async refund(input: RefundInput): Promise<RefundResult> {
    return offlineRefund(input);
  }

  verifyWebhook(): WebhookVerifyResult {
    return noWebhooks();
  }
}

/** True for providers whose money moves outside Khao Pad. */
export function isOfflineProvider(name: string | null | undefined): boolean {
  // "cod" = cash on delivery (cod.ts); spelled out here to avoid a cycle.
  return (
    name === PROMPTPAY_DIRECT || name === MANUAL_PROVIDER || name === "cod"
  );
}
