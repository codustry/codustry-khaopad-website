import { describe, expect, it } from "vitest";
import { checkSettlement, ORDER_CURRENCY } from "./beam-settle.server";
import { StripePaymentProvider } from "./stripe";

/**
 * Settlement compares the provider's reported amount with the order
 * total in satang. That comparison is only meaningful in the order's
 * currency, so an event reporting another currency must not settle.
 */
const order = { totalSatang: 25000, orderNumber: "KP-1" };

describe("checkSettlement currency", () => {
  it("orders are charged in THB", () => {
    expect(ORDER_CURRENCY).toBe("THB");
  });

  it("refuses a matching amount in another currency", () => {
    const r = checkSettlement(order, {
      amount: 25000,
      referenceId: "KP-1",
      currency: "usd",
    });
    expect(r).toEqual({ ok: false, reason: "currency USD != THB" });
  });

  it("accepts THB in any case", () => {
    for (const currency of ["THB", "thb", "Thb"]) {
      expect(
        checkSettlement(order, {
          amount: 25000,
          referenceId: "KP-1",
          currency,
        }),
      ).toEqual({ ok: true });
    }
  });

  it("accepts events that carry no currency (unchanged behaviour)", () => {
    expect(
      checkSettlement(order, { amount: 25000, referenceId: "KP-1" }),
    ).toEqual({ ok: true });
  });

  it("still refuses an amount mismatch in THB", () => {
    expect(
      checkSettlement(order, {
        amount: 100,
        referenceId: "KP-1",
        currency: "thb",
      }).ok,
    ).toBe(false);
  });
});

describe("Stripe webhook reports the session currency", () => {
  const SECRET = "whsec_currency_test";
  const provider = new StripePaymentProvider({
    secretKey: "sk_test_x",
    webhookSecret: SECRET,
  });

  async function sign(body: string): Promise<string> {
    const t = Math.floor(Date.now() / 1000);
    const enc = new TextEncoder();
    const key = await crypto.subtle.importKey(
      "raw",
      enc.encode(SECRET),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const sig = await crypto.subtle.sign(
      "HMAC",
      key,
      enc.encode(`${t}.${body}`),
    );
    const hex = Array.from(new Uint8Array(sig), (b) =>
      b.toString(16).padStart(2, "0"),
    ).join("");
    return `t=${t},v1=${hex}`;
  }

  it("passes session.currency through", async () => {
    const body = JSON.stringify({
      type: "checkout.session.completed",
      data: {
        object: {
          id: "cs_1",
          payment_intent: "pi_1",
          client_reference_id: "KP-1",
          amount_total: 25000,
          currency: "usd",
          payment_status: "paid",
        },
      },
    });
    const v = await provider.verifyWebhook(body, await sign(body));
    expect(v.ok && v.currency).toBe("usd");
    if (v.ok) {
      expect(
        checkSettlement(order, {
          amount: v.amount,
          referenceId: v.referenceId,
          currency: v.currency,
        }).ok,
      ).toBe(false);
    }
  });
});
