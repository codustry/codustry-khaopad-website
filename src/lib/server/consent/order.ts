/**
 * The buyer's consent, frozen onto the order at checkout
 * (`shop_orders.marketing_consent_json`, migration 0054).
 *
 * Two separate things are recorded, because PDPA treats them as
 * separate purposes:
 *
 *  - `purposes`: the cookie-banner decision in force when the order was
 *    placed (analytics / marketing / personalisation). Server-side
 *    conversion sending reads `purposes.marketing`.
 *  - `channels`: marketing contact consent from the checkout opt-in
 *    (email; LINE and SMS are carried as data, never pre-set). Unticked
 *    is the default and means "no", not "withdraw an earlier yes".
 */
import { normalizePolicyVersion, type ConsentRecord } from "$lib/consent";
import {
  NO_CHANNELS,
  setMarketingConsent,
  type MarketingChannels,
} from "./index";

export interface OrderConsentSnapshot {
  purposes: {
    analytics: boolean;
    marketing: boolean;
    personalisation: boolean;
  };
  channels: MarketingChannels;
  policyVersion: string;
  at: string;
  source: "checkout";
}

/** Build the snapshot from the consent cookie and the opt-in checkbox. */
export function buildOrderConsent(
  cookie: ConsentRecord,
  marketingOptIn: boolean,
  policyVersion: string,
  now: Date = new Date(),
): OrderConsentSnapshot {
  const decided = !!cookie.ts;
  return {
    purposes: {
      analytics: decided && cookie.analytics,
      marketing: decided && cookie.marketing,
      personalisation: decided && cookie.personalisation,
    },
    channels: { ...NO_CHANNELS, email: marketingOptIn },
    policyVersion: normalizePolicyVersion(policyVersion),
    at: now.toISOString(),
    source: "checkout",
  };
}

/** Parse the stored JSON. Anything malformed reads as "no consent". */
export function parseOrderConsent(
  raw: string | null | undefined,
): OrderConsentSnapshot | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<OrderConsentSnapshot> | null;
    if (!v || typeof v !== "object") return null;
    const p = (v.purposes ?? {}) as Partial<OrderConsentSnapshot["purposes"]>;
    const c = (v.channels ?? {}) as Partial<MarketingChannels>;
    return {
      purposes: {
        analytics: p.analytics === true,
        marketing: p.marketing === true,
        personalisation: p.personalisation === true,
      },
      channels: {
        email: c.email === true,
        line: c.line === true,
        sms: c.sms === true,
      },
      policyVersion: normalizePolicyVersion(v.policyVersion),
      at: typeof v.at === "string" ? v.at : "",
      source: "checkout",
    };
  } catch {
    return null;
  }
}

/**
 * Store the snapshot on the order and, when the buyer ticked the
 * opt-in, record email marketing consent on the customer (which also
 * writes the consent log). Never fails the checkout: errors are logged.
 */
export async function recordCheckoutConsent(
  d1: D1Database,
  input: {
    orderId: string;
    email: string;
    userId: string | null;
    snapshot: OrderConsentSnapshot;
    ipHash?: string | null;
  },
): Promise<void> {
  try {
    await d1
      .prepare(
        "UPDATE shop_orders SET marketing_consent_json = ?1 WHERE id = ?2",
      )
      .bind(JSON.stringify(input.snapshot), input.orderId)
      .run();
    if (input.snapshot.channels.email) {
      await setMarketingConsent(d1, {
        email: input.email,
        userId: input.userId,
        channels: { email: true },
        policyVersion: input.snapshot.policyVersion,
        source: "checkout",
        ipHash: input.ipHash ?? null,
      });
    }
  } catch (err) {
    console.warn(
      "[consent] checkout consent not recorded:",
      err instanceof Error ? err.message : err,
    );
  }
}
