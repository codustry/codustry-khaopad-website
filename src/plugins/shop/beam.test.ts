import { describe, it, expect, vi, afterEach } from "vitest";
import { BeamPaymentProvider, isStrictBase64 } from "./beam";

/**
 * Contract tests against BeamCheckout's REAL API.
 *
 * These exist because the adapter was originally written on the
 * assumption that Beam is "roughly Stripe-shaped". It is not, and it
 * bit twice: first auth/path/digest (#135 — bearer auth instead of
 * HTTP Basic, a missing merchant ID, `/v1` in the base URL instead of
 * `/api/v1` in the path, a hex webhook digest instead of base64), then
 * the request/webhook BODIES themselves (#151 — a guessed charges call
 * that real Beam 400s, and an invented webhook envelope that rejected
 * every genuine event after the HMAC passed).
 *
 * None of it was caught by a test, because nothing asserted the wire
 * format. These tests pin the format itself: auth per
 * https://docs.beamcheckout.com/get-started/authentication, and the
 * payment-link + flat-webhook shapes as validated against two
 * production Beam integrations by the #151 reporter.
 */

const CONFIG = {
  merchantId: "codustry-ova1t0",
  apiKey: "sk_test_abc123",
  webhookSecret: btoa("webhook-key-bytes"), // Beam stores this base64
  retryDelayMs: 0,
};

/** Matches ChargeInput in payment.ts — kept in one place so a shape change breaks once. */
const CHARGE = {
  orderId: "ord_1",
  orderNumber: "KP-2026-000123",
  description: "test charge",
  amount: 10000,
  currency: "THB",
  customerEmail: "buyer@example.com",
  returnUrl: "https://example.com/return",
};

/**
 * What a successful POST /api/v1/payment-links returns, per the OpenAPI
 * spec (CreatePaymentLinkResponse): `id`, NOT `paymentLinkId`. The old
 * fixture used `paymentLinkId`, so the tests agreed with a bug that
 * stored no link id for any real hosted-page payment.
 */
const LINK_RESPONSE = { id: "plink_1", url: "https://pay.example" };

afterEach(() => vi.restoreAllMocks());

function mockFetch(body: unknown, ok = true, status?: number) {
  const spy = vi.fn().mockResolvedValue({
    ok,
    status: status ?? (ok ? 200 : 400),
    json: async () => body,
    text: async () => JSON.stringify(body),
  });
  vi.stubGlobal("fetch", spy);
  return spy;
}

describe("Beam authentication", () => {
  it("uses HTTP Basic with base64(merchantId:apiKey), NOT bearer", async () => {
    const fetchSpy = mockFetch(LINK_RESPONSE);
    const provider = new BeamPaymentProvider(CONFIG);
    await provider.createCharge(CHARGE);

    const headers = fetchSpy.mock.calls[0][1].headers as Record<string, string>;
    const expected = `Basic ${btoa("codustry-ova1t0:sk_test_abc123")}`;
    expect(headers.authorization).toBe(expected);
    expect(headers.authorization).not.toMatch(/^Bearer/);
  });

  it("posts to /api/v1/payment-links on the bare host", async () => {
    // The version belongs in the path, not the base URL. And it is
    // payment-links, NOT charges — direct charges require ONE
    // pre-chosen paymentMethod (Beam 400s without it), while our
    // checkout promises method choice on the hosted page (#151).
    const fetchSpy = mockFetch(LINK_RESPONSE);
    await new BeamPaymentProvider(CONFIG).createCharge(CHARGE);
    expect(fetchSpy.mock.calls[0][0]).toBe(
      "https://api.beamcheckout.com/api/v1/payment-links",
    );
  });

  it("honours a sandbox base URL override", async () => {
    const fetchSpy = mockFetch(LINK_RESPONSE);
    await new BeamPaymentProvider({
      ...CONFIG,
      baseUrl: "https://playground.api.beamcheckout.com",
    }).createCharge(CHARGE);
    expect(fetchSpy.mock.calls[0][0]).toBe(
      "https://playground.api.beamcheckout.com/api/v1/payment-links",
    );
  });

  it("refuses to construct without a merchant ID", () => {
    // Failing loudly at construction beats 401-ing on every charge with
    // an error the customer sees at checkout.
    expect(
      () => new BeamPaymentProvider({ ...CONFIG, merchantId: "" }),
    ).toThrow(/merchantId is required/);
  });

  it("refuses to construct without an api key or webhook secret", () => {
    expect(() => new BeamPaymentProvider({ ...CONFIG, apiKey: "" })).toThrow(
      /apiKey is required/,
    );
    expect(
      () => new BeamPaymentProvider({ ...CONFIG, webhookSecret: "" }),
    ).toThrow(/webhookSecret is required/);
  });

  it("encodes non-ASCII credentials as UTF-8 before base64", () => {
    // btoa is byte-oriented and throws on code points > 255. Encoding
    // first means an unusual merchant id degrades to a wrong header
    // rather than an exception inside checkout.
    expect(
      () => new BeamPaymentProvider({ ...CONFIG, merchantId: "ร้าน-ทดสอบ" }),
    ).not.toThrow();
  });
});

describe("Beam payment-link creation (#151)", () => {
  const provider = new BeamPaymentProvider(CONFIG);

  function sentBody(spy: ReturnType<typeof mockFetch>) {
    return JSON.parse(spy.mock.calls[0][1].body as string) as Record<
      string,
      unknown
    >;
  }

  it("nests netAmount/currency/referenceId/description under `order`", async () => {
    // Top-level money fields 400 on real Beam — the nesting is the
    // validated shape, not a style choice.
    const spy = mockFetch(LINK_RESPONSE);
    await provider.createCharge(CHARGE);
    const body = sentBody(spy);
    expect(body.order).toEqual({
      netAmount: 10000, // integer satang, never decimal baht
      currency: "THB",
      referenceId: "KP-2026-000123",
      description: "test charge",
    });
    expect(body).not.toHaveProperty("netAmount");
    expect(body).not.toHaveProperty("currency");
  });

  it("sets referenceId to the ORDER NUMBER — the webhook join key", async () => {
    // Beam echoes referenceId in every webhook. Before a charge exists
    // it is the ONLY key the payment webhook shares with checkout.
    const spy = mockFetch(LINK_RESPONSE);
    await provider.createCharge(CHARGE);
    const order = sentBody(spy).order as Record<string, unknown>;
    expect(order.referenceId).toBe(CHARGE.orderNumber);
  });

  it("falls back to metadata.orderNumber, then orderId, for referenceId", async () => {
    const spy = mockFetch(LINK_RESPONSE);
    const { orderNumber: _omit, ...noNumber } = CHARGE;
    await provider.createCharge({
      ...noNumber,
      metadata: { orderNumber: "KP-META-1" },
    });
    expect((sentBody(spy).order as Record<string, unknown>).referenceId).toBe(
      "KP-META-1",
    );

    const spy2 = mockFetch(LINK_RESPONSE);
    await provider.createCharge(noNumber);
    expect((sentBody(spy2).order as Record<string, unknown>).referenceId).toBe(
      "ord_1",
    );
  });

  it("uses `redirectUrl` (not returnUrl) and sends an ISO expiresAt", async () => {
    const spy = mockFetch(LINK_RESPONSE);
    const before = Date.now();
    await provider.createCharge(CHARGE);
    const body = sentBody(spy);
    expect(body.redirectUrl).toBe("https://example.com/return");
    expect(body).not.toHaveProperty("returnUrl");
    expect(body).not.toHaveProperty("return_url");
    // expiresAt: ISO timestamp roughly now + 60 minutes.
    const expires = Date.parse(body.expiresAt as string);
    expect(Number.isNaN(expires)).toBe(false);
    expect(expires - before).toBeGreaterThan(55 * 60 * 1000);
    expect(expires - before).toBeLessThan(65 * 60 * 1000);
  });

  it("sends NO customer_email and NO metadata — Beam has no such fields", async () => {
    const spy = mockFetch(LINK_RESPONSE);
    await provider.createCharge({ ...CHARGE, metadata: { foo: "bar" } });
    const raw = spy.mock.calls[0][1].body as string;
    expect(raw).not.toContain("customer_email");
    expect(raw).not.toContain("customerEmail");
    expect(raw).not.toContain("metadata");
  });

  it("declares the method mix via linkSettings", async () => {
    const spy = mockFetch(LINK_RESPONSE);
    await provider.createCharge(CHARGE);
    expect(sentBody(spy).linkSettings).toEqual({
      card: { isEnabled: true },
      cardInstallments: { isEnabled: false },
      qrPromptPay: { isEnabled: true },
      eWallets: { isEnabled: true },
      mobileBanking: { isEnabled: false },
      buyNowPayLater: { isEnabled: false },
    });
  });

  it("sends BOTH idempotency header spellings so client retries are safe", async () => {
    // The official docs name the header `X-Beam-Idempotency-Key` (12h
    // retention, 412 on body mismatch); plain `Idempotency-Key` has
    // worked against live Beam. Both are sent — belt and braces.
    const spy = mockFetch(LINK_RESPONSE);
    await provider.createCharge(CHARGE);
    const headers = spy.mock.calls[0][1].headers as Record<string, string>;
    expect(headers["idempotency-key"]).toBe("ord_1");
    expect(headers["x-beam-idempotency-key"]).toBe("ord_1");
  });

  it("treats a 412 (key reuse, different body) as non-retryable", async () => {
    // Beam 412s when an Idempotency-Key is replayed with a DIFFERENT
    // body — retrying the same request can never succeed.
    mockFetch({ error: "precondition failed" }, false, 412);
    const res = await provider.createCharge(CHARGE);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.code).toBe("IDEMPOTENCY_CONFLICT");
      // The SAME key can never succeed; a deliberate retry needs a new
      // `attempt` (v4.6.0, #219).
      expect(res.message).toMatch(/new `attempt`/);
    }
  });

  it("maps id → providerChargeId and url → paymentUrl", async () => {
    mockFetch(LINK_RESPONSE);
    const res = await provider.createCharge(CHARGE);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.providerChargeId).toBe("plink_1");
      expect(res.paymentUrl).toBe("https://pay.example");
    }
  });

  it("still accepts a legacy paymentLinkId-shaped response", async () => {
    mockFetch({ paymentLinkId: "plink_legacy", url: "https://pay.example" });
    const res = await provider.createCharge(CHARGE);
    expect(res.ok && res.providerChargeId).toBe("plink_legacy");
  });
});

describe("Beam in-page QR charge (#156)", () => {
  const provider = new BeamPaymentProvider(CONFIG);

  /**
   * Documented response shape, per
   * https://docs.beamcheckout.com/charges/charges-api — `encodedImage`
   * (with its `expiry`) at the TOP level, alongside chargeId and
   * actionRequired: "ENCODED_IMAGE".
   */
  const QR_RESPONSE = {
    chargeId: "ch_qr_1",
    actionRequired: "ENCODED_IMAGE",
    paymentMethodType: "QR_PROMPT_PAY",
    encodedImage: {
      imageBase64Encoded: "iVBORw0KGgoFAKE",
      expiry: "2026-08-05T13:00:00.000Z",
      rawData: "Sample QR Code for payment",
    },
  };

  function sentBody(spy: ReturnType<typeof mockFetch>) {
    return JSON.parse(spy.mock.calls[0][1].body as string) as Record<
      string,
      unknown
    >;
  }

  it("posts to /api/v1/charges with TOP-LEVEL money fields — no `order` block", async () => {
    // Direct charges take {amount, currency, referenceId, returnUrl}
    // at the top level, per
    // https://docs.beamcheckout.com/charges/charges-api — unlike
    // payment links, where money nests under `order` (#151).
    const spy = mockFetch(QR_RESPONSE);
    await provider.createQrCharge(CHARGE);
    expect(spy.mock.calls[0][0]).toBe(
      "https://api.beamcheckout.com/api/v1/charges",
    );
    const body = sentBody(spy);
    expect(body.amount).toBe(10000); // integer satang, never decimal baht
    expect(body.currency).toBe("THB");
    expect(body.referenceId).toBe("KP-2026-000123");
    expect(body.returnUrl).toBe("https://example.com/return");
    expect(body).not.toHaveProperty("order");
    expect(body).not.toHaveProperty("netAmount");
  });

  it("selects QR PromptPay via paymentMethod with an expiryTime", async () => {
    const spy = mockFetch(QR_RESPONSE);
    const before = Date.now();
    await provider.createQrCharge(CHARGE);
    const pm = sentBody(spy).paymentMethod as {
      paymentMethodType: string;
      qrPromptPay: { expiryTime: string };
    };
    expect(pm.paymentMethodType).toBe("QR_PROMPT_PAY");
    // expiryTime: ISO timestamp in the near future (30-minute TTL).
    const expiry = Date.parse(pm.qrPromptPay.expiryTime);
    expect(Number.isNaN(expiry)).toBe(false);
    expect(expiry - before).toBeGreaterThan(25 * 60 * 1000);
    expect(expiry - before).toBeLessThan(35 * 60 * 1000);
  });

  it("suffixes both idempotency keys with :qr — distinct from the link key", async () => {
    // The same order may try QR first and fall back to a hosted link;
    // both calls must not collide on one idempotency scope.
    const spy = mockFetch(QR_RESPONSE);
    await provider.createQrCharge(CHARGE);
    const headers = spy.mock.calls[0][1].headers as Record<string, string>;
    expect(headers["idempotency-key"]).toBe("ord_1:qr");
    expect(headers["x-beam-idempotency-key"]).toBe("ord_1:qr");
  });

  it("maps the top-level encodedImage → a data:image/png;base64 URI", async () => {
    mockFetch(QR_RESPONSE);
    const res = await provider.createQrCharge(CHARGE);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.qrImage).toBe("data:image/png;base64,iVBORw0KGgoFAKE");
      expect(res.providerChargeId).toBe("ch_qr_1");
      expect(res.qrExpiresAt).toBe("2026-08-05T13:00:00.000Z");
    }
  });

  it("still accepts the legacy nested paymentMethod.qrPromptPay path", async () => {
    // A deployment observed live (#156) returned the image nested —
    // kept as a fallback so it cannot regress while Beam migrates.
    mockFetch({
      chargeId: "ch_qr_2",
      paymentMethod: {
        qrPromptPay: { encodedImage: { imageBase64Encoded: "NESTED64" } },
      },
    });
    const res = await provider.createQrCharge(CHARGE);
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.qrImage).toBe("data:image/png;base64,NESTED64");
  });

  it("returns ok:false when the response carries no QR image", async () => {
    mockFetch({ chargeId: "ch_1" });
    const res = await provider.createQrCharge(CHARGE);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("NO_QR_IN_RESPONSE");
  });

  it("returns ok:false on an HTTP error — never throws", async () => {
    mockFetch({ error: "bad shape" }, false, 400);
    const res = await provider.createQrCharge(CHARGE);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("HTTP_400");
  });

  it("returns ok:false on a network failure — never throws", async () => {
    // CRITICAL SAFETY: any QR failure must be non-fatal so the caller
    // can fall back to the hosted payment link.
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("boom")));
    await expect(provider.createQrCharge(CHARGE)).resolves.toMatchObject({
      ok: false,
      code: "NETWORK_ERROR",
    });
  });
});

describe("Beam refunds (refunds-api)", () => {
  // Shapes per https://docs.beamcheckout.com/refunds/refunds-api —
  // this replaces the old guessed snake_case body (#151 point 4).
  const provider = new BeamPaymentProvider(CONFIG);
  const REFUND = {
    providerChargeId: "ch_real_1",
    amount: 5000,
    currency: "THB",
    reason: "customer request",
  };

  function sentBody(spy: ReturnType<typeof mockFetch>) {
    return JSON.parse(spy.mock.calls[0][1].body as string) as Record<
      string,
      unknown
    >;
  }

  it("posts a camelCase {chargeId, amount, reason} body — NO currency", async () => {
    const spy = mockFetch({ refundId: "rf_1" });
    await provider.refund(REFUND);
    expect(spy.mock.calls[0][0]).toBe(
      "https://api.beamcheckout.com/api/v1/refunds",
    );
    const body = sentBody(spy);
    expect(body).toEqual({
      chargeId: "ch_real_1",
      amount: 5000,
      reason: "customer request",
    });
    // The old guessed shape must be gone: snake_case chargeId and a
    // currency field (the refund inherits the charge's currency).
    expect(body).not.toHaveProperty("charge_id");
    expect(body).not.toHaveProperty("currency");
  });

  it("forwards the refund's idempotency key so a resubmission cannot refund twice", async () => {
    const spy = mockFetch({ refundId: "rf_1" });
    await provider.refund({ ...REFUND, idempotencyKey: "nonce-1" });
    const headers = spy.mock.calls[0][1].headers as Record<string, string>;
    expect(headers["x-beam-idempotency-key"]).toBe("refund:nonce-1");
    expect(headers["idempotency-key"]).toBe("refund:nonce-1");
  });

  it("ALWAYS sends an explicit amount — omitted/0 means 'max refundable' on Beam", async () => {
    // A dropped amount silently becomes a FULL refund on Beam's side.
    const spy = mockFetch({ refundId: "rf_1" });
    await provider.refund(REFUND);
    expect(sentBody(spy).amount).toBe(5000);
  });

  it("supplies a default reason when the admin left it blank — the field is required", async () => {
    const spy = mockFetch({ refundId: "rf_1" });
    await provider.refund({ ...REFUND, reason: undefined });
    expect(sentBody(spy).reason).toBe("Merchant-initiated refund");
  });

  it("maps the {refundId} response to providerRefundId", async () => {
    mockFetch({ refundId: "rf_doc_1" });
    const res = await provider.refund(REFUND);
    expect(res).toEqual({ ok: true, providerRefundId: "rf_doc_1" });
  });

  it("fails loudly when the response carries no refundId", async () => {
    mockFetch({});
    const res = await provider.refund(REFUND);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("NO_REFUND_ID_IN_RESPONSE");
  });

  it("appends the card-only-partial constraint to 4xx rejections", async () => {
    // Beam: "Partial refund is only supported for CARD payment method
    // charges" — a PromptPay partial 4xxes. The admin must see WHY,
    // and the adapter must never silently retry as a full refund.
    mockFetch({ error: "partial refund not supported" }, false, 400);
    const res = await provider.refund(REFUND);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.code).toBe("HTTP_400");
      expect(res.message).toMatch(/CARD charges only/);
      expect(res.message).toContain(
        "docs.beamcheckout.com/refunds/refunds-api",
      );
    }
  });

  it("does not append the card-only hint to server errors", async () => {
    mockFetch({ error: "internal" }, false, 500);
    const res = await provider.refund(REFUND);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.message).not.toMatch(/CARD charges only/);
  });

  it("returns ok:false on network failure — never throws", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("boom")));
    await expect(provider.refund(REFUND)).resolves.toMatchObject({
      ok: false,
      code: "NETWORK_ERROR",
    });
  });
});

describe("Beam webhook verification", () => {
  const provider = new BeamPaymentProvider(CONFIG);

  /** Reference implementation of Beam's documented scheme. */
  async function sign(body: string, base64Key: string): Promise<string> {
    const keyBytes = Uint8Array.from(atob(base64Key), (c) => c.charCodeAt(0));
    const key = await crypto.subtle.importKey(
      "raw",
      keyBytes,
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const sig = await crypto.subtle.sign(
      "HMAC",
      key,
      new TextEncoder().encode(body),
    );
    return btoa(
      Array.from(new Uint8Array(sig), (b) => String.fromCharCode(b)).join(""),
    );
  }

  const body = JSON.stringify({ data: { status: "succeeded", id: "chg_1" } });

  it("accepts a correctly base64-signed payload", async () => {
    const result = await provider.verifyWebhook(
      body,
      await sign(body, CONFIG.webhookSecret),
    );
    expect(result.ok).toBe(true);
  });

  it("rejects a hex digest", async () => {
    // The previous implementation produced hex. Beam sends base64, so
    // every real webhook would have been rejected — orders paid but
    // never confirmed.
    const keyBytes = Uint8Array.from(atob(CONFIG.webhookSecret), (c) =>
      c.charCodeAt(0),
    );
    const key = await crypto.subtle.importKey(
      "raw",
      keyBytes,
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const sig = await crypto.subtle.sign(
      "HMAC",
      key,
      new TextEncoder().encode(body),
    );
    const hex = Array.from(new Uint8Array(sig), (b) =>
      b.toString(16).padStart(2, "0"),
    ).join("");

    const result = await provider.verifyWebhook(body, hex);
    expect(result.ok).toBe(false);
  });

  it("decodes the base64 HMAC key before signing", async () => {
    // Using the base64 STRING as key material (rather than its decoded
    // bytes) yields a digest that never matches.
    const wrong = await (async () => {
      const key = await crypto.subtle.importKey(
        "raw",
        new TextEncoder().encode(CONFIG.webhookSecret),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign"],
      );
      const sig = await crypto.subtle.sign(
        "HMAC",
        key,
        new TextEncoder().encode(body),
      );
      return btoa(
        Array.from(new Uint8Array(sig), (b) => String.fromCharCode(b)).join(""),
      );
    })();

    expect((await provider.verifyWebhook(body, wrong)).ok).toBe(false);
  });

  it("rejects a tampered body", async () => {
    const sig = await sign(body, CONFIG.webhookSecret);
    const tampered = JSON.stringify({
      data: { status: "succeeded", id: "chg_ATTACKER" },
    });
    expect((await provider.verifyWebhook(tampered, sig)).ok).toBe(false);
  });

  it("rejects a missing signature", async () => {
    const result = await provider.verifyWebhook(body, "");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe("MISSING_SIGNATURE");
  });

  it("does not lowercase the signature", async () => {
    // base64 is case-sensitive; lowercasing guarantees a mismatch. The
    // old implementation did exactly that.
    const sig = await sign(body, CONFIG.webhookSecret);
    expect(sig).not.toBe(sig.toLowerCase()); // fixture has mixed case
    expect((await provider.verifyWebhook(body, sig)).ok).toBe(true);
  });

  it("tolerates a sha256= prefix", async () => {
    const sig = await sign(body, CONFIG.webhookSecret);
    expect((await provider.verifyWebhook(body, `sha256=${sig}`)).ok).toBe(true);
  });

  // ── Audit F8: the raw-string fallback must actually be reachable ──
  it("uses RAW key material for a plain-ASCII (non-base64) secret", async () => {
    // The old code was `try { atob(secret) } catch { raw }`. atob only
    // throws on characters outside the base64 ALPHABET — "mysecret123"
    // is alphabet-valid, so atob decoded it to garbage WITHOUT
    // throwing and the raw-string branch never fired for exactly the
    // input it was written for. Operators got permanent, silent
    // signature failures. Strict validation (length % 4, padding)
    // rejects it up front, so the raw fallback now runs.
    const RAW_SECRET = "mysecret123"; // 11 chars — not a multiple of 4
    const rawProvider = new BeamPaymentProvider({
      ...CONFIG,
      webhookSecret: RAW_SECRET,
    });
    // Sign with the secret used AS RAW BYTES — what the fallback promises.
    const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(RAW_SECRET),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const sig = await crypto.subtle.sign(
      "HMAC",
      key,
      new TextEncoder().encode(body),
    );
    const expected = btoa(
      Array.from(new Uint8Array(sig), (b) => String.fromCharCode(b)).join(""),
    );
    const result = await rawProvider.verifyWebhook(body, expected);
    expect(result.ok).toBe(true);
  });

  it("still base64-DECODES a properly base64 secret (no regression)", async () => {
    // The strict check must not push valid base64 secrets — the
    // documented, overwhelmingly common case — onto the raw path.
    const result = await provider.verifyWebhook(
      body,
      await sign(body, CONFIG.webhookSecret),
    );
    expect(result.ok).toBe(true);
  });

  it("classifies base64-alphabet-but-malformed secrets as NOT base64", async () => {
    // "mysecret123" is the exact string from the audit finding: every
    // character is in the base64 alphabet, so atob() does not throw,
    // but the length is not a multiple of 4 — it is not real base64.
    expect(isStrictBase64("mysecret123")).toBe(false);
    expect(isStrictBase64(btoa("webhook-key-bytes"))).toBe(true);
    expect(isStrictBase64("")).toBe(false);
    // Non-alphabet characters.
    expect(isStrictBase64("not base64!!")).toBe(false);
  });
});

describe("Beam webhook payload parsing (#151)", () => {
  const provider = new BeamPaymentProvider(CONFIG);

  /** Same reference signer as above — real payloads still get real HMACs. */
  async function sign(body: string): Promise<string> {
    const keyBytes = Uint8Array.from(atob(CONFIG.webhookSecret), (c) =>
      c.charCodeAt(0),
    );
    const key = await crypto.subtle.importKey(
      "raw",
      keyBytes,
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const sig = await crypto.subtle.sign(
      "HMAC",
      key,
      new TextEncoder().encode(body),
    );
    return btoa(
      Array.from(new Uint8Array(sig), (b) => String.fromCharCode(b)).join(""),
    );
  }

  /** A REAL Beam body: flat, no {event_type, data} envelope. */
  const FLAT = JSON.stringify({
    chargeId: "ch_real_1",
    referenceId: "KP-2026-000123",
    status: "succeeded",
    amount: 10000,
    currency: "THB",
  });

  it("parses the FLAT body — not the invented {event_type, data} envelope", async () => {
    // The old parser demanded data.status and 400'd every genuine
    // webhook AFTER the HMAC passed. Beam retried ~10x, gave up, and
    // every paid order stayed pending forever.
    const result = await provider.verifyWebhook(FLAT, await sign(FLAT));
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.status).toBe("succeeded");
      expect(result.amount).toBe(10000);
    }
  });

  it("populates providerChargeId from the flat chargeId", async () => {
    const result = await provider.verifyWebhook(FLAT, await sign(FLAT));
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.providerChargeId).toBe("ch_real_1");
  });

  it("carries referenceId through — the pre-charge order join key", async () => {
    const result = await provider.verifyWebhook(FLAT, await sign(FLAT));
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.referenceId).toBe("KP-2026-000123");
  });

  it("takes the event name from the eventName parameter (X-Beam-Event header)", async () => {
    // The event name is NOT in the body — the route reads the
    // X-Beam-Event request header and passes it in.
    const result = await provider.verifyWebhook(
      FLAT,
      await sign(FLAT),
      "charge.succeeded",
    );
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.eventType).toBe("charge.succeeded");
  });

  it("normalizes failed and refunded statuses", async () => {
    for (const s of ["failed", "refunded"] as const) {
      const body = JSON.stringify({ chargeId: "ch_1", status: s });
      const result = await provider.verifyWebhook(body, await sign(body));
      expect(result.ok).toBe(true);
      if (result.ok) expect(result.status).toBe(s);
    }
  });

  it("maps unknown or absent statuses to 'pending' — never rejects a signed novel payload", async () => {
    // Rejecting a signed-but-unfamiliar event makes Beam retry-storm.
    // Unknown statuses degrade to pending; the route logs and 200s.
    for (const body of [
      JSON.stringify({ chargeId: "ch_1", status: "authorized_v2" }),
      JSON.stringify({ chargeId: "ch_1" }),
      JSON.stringify({ referenceId: "KP-1", status: 42 }),
    ]) {
      const result = await provider.verifyWebhook(body, await sign(body));
      expect(result.ok).toBe(true);
      if (result.ok) expect(result.status).toBe("pending");
    }
  });

  it("compares statuses case-insensitively", async () => {
    const body = JSON.stringify({ chargeId: "ch_1", status: "SUCCEEDED" });
    const result = await provider.verifyWebhook(body, await sign(body));
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.status).toBe("succeeded");
  });

  it("passes refund event payloads through: refundId + UPPERCASE status", async () => {
    // Per https://docs.beamcheckout.com/webhook-event-types, refunds
    // arrive as refund.succeeded/refund.failed events whose payload is
    // {refundId, chargeId, referenceId, amount, status, refundReason}
    // with UPPERCASE statuses — "refunded" never appears as a CHARGE
    // status. The route keys ledger idempotency on the refundId.
    const body = JSON.stringify({
      refundId: "rf_evt_1",
      chargeId: "ch_real_1",
      referenceId: "KP-2026-000123",
      amount: 5000,
      currency: "THB",
      status: "SUCCEEDED",
      refundReason: "Customer requested refund",
    });
    const result = await provider.verifyWebhook(
      body,
      await sign(body),
      "refund.succeeded",
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.eventType).toBe("refund.succeeded");
      expect(result.providerRefundId).toBe("rf_evt_1");
      expect(result.providerChargeId).toBe("ch_real_1");
      expect(result.referenceId).toBe("KP-2026-000123");
      expect(result.amount).toBe(5000);
      // Case-insensitive normalization copes with the uppercase.
      expect(result.status).toBe("succeeded");
    }
  });

  it("normalizes a refund.failed FAILED status", async () => {
    const body = JSON.stringify({
      refundId: "rf_evt_2",
      chargeId: "ch_real_1",
      status: "FAILED",
      failureCode: "insufficient_balance",
    });
    const result = await provider.verifyWebhook(
      body,
      await sign(body),
      "refund.failed",
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.status).toBe("failed");
      expect(result.providerRefundId).toBe("rf_evt_2");
    }
  });

  it("returns an empty providerChargeId when the event predates a charge", async () => {
    // Link-lifecycle events can fire before any charge exists. The
    // route then joins on referenceId instead.
    const body = JSON.stringify({ referenceId: "KP-2026-000123", status: "x" });
    const result = await provider.verifyWebhook(body, await sign(body));
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.providerChargeId).toBe("");
      expect(result.referenceId).toBe("KP-2026-000123");
    }
  });
});
