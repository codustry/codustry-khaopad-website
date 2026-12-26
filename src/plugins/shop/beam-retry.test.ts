/**
 * Beam transient-failure retry (one retry on 5xx / network error).
 *
 * The rule under test is "never double-charge, never double-refund":
 *   - a GET, or a POST carrying an idempotency key, is retried once;
 *   - the retry resends the SAME key and the SAME body bytes, so Beam's
 *     same-key + same-body replay returns the original charge instead
 *     of creating a second one (a rebuilt body carries a new expiry and
 *     Beam would 412 it);
 *   - an unkeyed POST (a refund called without idempotencyKey) is never
 *     retried, and 4xx (412 included) is final.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { BeamPaymentProvider, isDeadBeamStatus } from "./beam";

const CONFIG = {
  merchantId: "codustry-ova1t0",
  apiKey: "sk_test_abc123",
  webhookSecret: btoa("webhook-key-bytes"),
  retryDelayMs: 0,
};

const CHARGE = {
  orderId: "ord_1",
  orderNumber: "KP-2026-000123",
  description: "test charge",
  amount: 10000,
  currency: "THB",
  customerEmail: "buyer@example.com",
  returnUrl: "https://example.com/return",
};

type Reply = { status: number; body?: unknown } | "network";

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/** Replies in order; the last reply repeats. Records every call. */
function sequence(...replies: Reply[]) {
  let i = 0;
  const spy = vi.fn(async (_url: string, _init?: RequestInit) => {
    const reply = replies[Math.min(i, replies.length - 1)];
    i++;
    if (reply === "network") throw new TypeError("fetch failed");
    return {
      ok: reply.status >= 200 && reply.status < 300,
      status: reply.status,
      body: null,
      json: async () => reply.body,
      text: async () =>
        typeof reply.body === "string"
          ? reply.body
          : JSON.stringify(reply.body ?? ""),
    };
  });
  vi.stubGlobal("fetch", spy);
  return spy;
}

const initOf = (spy: ReturnType<typeof sequence>, i: number) =>
  spy.mock.calls[i][1] as RequestInit & { headers: Record<string, string> };

const QR_OK = {
  chargeId: "ch_qr_1",
  actionRequired: "ENCODED_IMAGE",
  encodedImage: { imageBase64Encoded: "iVBORw0KGgo=", expiry: "2026-12-25" },
};

describe("payment-link create: one retry, same key, same bytes", () => {
  it("502 then 200 → one link, both requests carry the same key and body", async () => {
    const spy = sequence(
      { status: 502, body: "<html>bad gateway</html>" },
      { status: 200, body: { id: "plink_1", url: "https://pay.example" } },
    );
    const res = await new BeamPaymentProvider(CONFIG).createCharge(CHARGE);
    expect(res).toEqual({
      ok: true,
      providerChargeId: "plink_1",
      paymentUrl: "https://pay.example",
    });
    expect(spy).toHaveBeenCalledTimes(2);
    const [a, b] = [initOf(spy, 0), initOf(spy, 1)];
    expect(a.headers["idempotency-key"]).toBe("ord_1");
    expect(b.headers["idempotency-key"]).toBe("ord_1");
    expect(b.headers["x-beam-idempotency-key"]).toBe("ord_1");
    // Byte-identical body: the expiry is NOT recomputed for the retry.
    expect(typeof a.body).toBe("string");
    expect(b.body).toBe(a.body);
  });

  it("the body is identical even when the clock moves between attempts", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-25T10:00:00.000Z"));
    let calls = 0;
    const spy = vi.fn(async () => {
      calls++;
      // Time passes between the attempts.
      vi.setSystemTime(new Date("2026-12-25T10:00:05.000Z"));
      return calls === 1
        ? { ok: false, status: 503, body: null, text: async () => "" }
        : {
            ok: true,
            status: 200,
            body: null,
            json: async () => ({ id: "plink_1", url: "https://pay" }),
          };
    });
    vi.stubGlobal("fetch", spy);
    await new BeamPaymentProvider(CONFIG).createCharge(CHARGE);
    const bodies = spy.mock.calls.map(
      (c) => (c as unknown as [string, RequestInit])[1].body,
    );
    expect(bodies[0]).toBe(bodies[1]);
    expect(JSON.parse(String(bodies[0])).expiresAt).toBe(
      "2026-12-25T11:00:00.000Z",
    );
  });

  it("502 twice → HTTP_502 after exactly two requests (no third)", async () => {
    const spy = sequence({ status: 502, body: "bad gateway" });
    const res = await new BeamPaymentProvider(CONFIG).createCharge(CHARGE);
    expect(res).toMatchObject({ ok: false, code: "HTTP_502" });
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it("a network error then 200 is retried with the same key and body", async () => {
    const spy = sequence("network", {
      status: 200,
      body: { id: "plink_1", url: "https://pay.example" },
    });
    const res = await new BeamPaymentProvider(CONFIG).createCharge(CHARGE);
    expect(res).toMatchObject({ ok: true, providerChargeId: "plink_1" });
    expect(spy).toHaveBeenCalledTimes(2);
    expect(initOf(spy, 1).body).toBe(initOf(spy, 0).body);
    expect(initOf(spy, 1).headers["idempotency-key"]).toBe("ord_1");
  });

  it("two network errors → NETWORK_ERROR, never throws", async () => {
    const spy = sequence("network");
    await expect(
      new BeamPaymentProvider(CONFIG).createCharge(CHARGE),
    ).resolves.toMatchObject({ ok: false, code: "NETWORK_ERROR" });
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it("4xx is final: a 400 or a 412 is not retried", async () => {
    let spy = sequence({ status: 400, body: { error: "bad" } });
    expect(
      await new BeamPaymentProvider(CONFIG).createCharge(CHARGE),
    ).toMatchObject({ ok: false, code: "HTTP_400" });
    expect(spy).toHaveBeenCalledTimes(1);

    spy = sequence({ status: 412, body: { error: "conflict" } });
    expect(
      await new BeamPaymentProvider(CONFIG).createCharge(CHARGE),
    ).toMatchObject({ ok: false, code: "IDEMPOTENCY_CONFLICT" });
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("a deliberate new attempt still uses its own key on both tries", async () => {
    const spy = sequence(
      { status: 500 },
      { status: 200, body: { id: "plink_2", url: "https://pay" } },
    );
    await new BeamPaymentProvider(CONFIG).createCharge({
      ...CHARGE,
      attempt: "a2",
    });
    expect(initOf(spy, 0).headers["idempotency-key"]).toBe("ord_1:link:a2");
    expect(initOf(spy, 1).headers["idempotency-key"]).toBe("ord_1:link:a2");
  });

  it("waits the configured delay before retrying", async () => {
    vi.useFakeTimers();
    const spy = sequence(
      { status: 502 },
      { status: 200, body: { id: "plink_1", url: "https://pay" } },
    );
    const pending = new BeamPaymentProvider({
      ...CONFIG,
      retryDelayMs: 600,
    }).createCharge(CHARGE);
    await vi.advanceTimersByTimeAsync(599);
    expect(spy).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await expect(pending).resolves.toMatchObject({ ok: true });
    expect(spy).toHaveBeenCalledTimes(2);
  });
});

describe("QR charge create: one retry, same key, same bytes", () => {
  it("502 then 200 → one charge id, same `:qr` key and body", async () => {
    const spy = sequence({ status: 502 }, { status: 200, body: QR_OK });
    const res = await new BeamPaymentProvider(CONFIG).createQrCharge(CHARGE);
    expect(res).toMatchObject({ ok: true, providerChargeId: "ch_qr_1" });
    expect(spy).toHaveBeenCalledTimes(2);
    expect(initOf(spy, 0).headers["idempotency-key"]).toBe("ord_1:qr");
    expect(initOf(spy, 1).headers["idempotency-key"]).toBe("ord_1:qr");
    expect(initOf(spy, 1).body).toBe(initOf(spy, 0).body);
  });

  it("502 twice → HTTP_502, so checkout falls back to the hosted link", async () => {
    const spy = sequence({ status: 502 });
    expect(
      await new BeamPaymentProvider(CONFIG).createQrCharge(CHARGE),
    ).toMatchObject({ ok: false, code: "HTTP_502" });
    expect(spy).toHaveBeenCalledTimes(2);
  });
});

describe("refunds: retried only when keyed", () => {
  const REFUND = {
    providerChargeId: "ch_1",
    amount: 5000,
    currency: "THB",
    reason: "test",
  };

  it("a refund WITHOUT an idempotency key is never retried (could refund twice)", async () => {
    const spy = sequence(
      { status: 502 },
      { status: 200, body: { refundId: "r" } },
    );
    const res = await new BeamPaymentProvider(CONFIG).refund(REFUND);
    expect(res).toMatchObject({ ok: false, code: "HTTP_502" });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(initOf(spy, 0).headers["idempotency-key"]).toBeUndefined();
  });

  it("an unkeyed refund that hits a network error is not retried either", async () => {
    const spy = sequence("network", { status: 200, body: { refundId: "r" } });
    expect(await new BeamPaymentProvider(CONFIG).refund(REFUND)).toMatchObject({
      ok: false,
      code: "NETWORK_ERROR",
    });
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("a keyed refund is retried once with the same key and body → one refund id", async () => {
    const spy = sequence(
      { status: 503 },
      { status: 200, body: { refundId: "rfd_1" } },
    );
    const res = await new BeamPaymentProvider(CONFIG).refund({
      ...REFUND,
      idempotencyKey: "nonce-1",
    });
    expect(res).toEqual({ ok: true, providerRefundId: "rfd_1" });
    expect(spy).toHaveBeenCalledTimes(2);
    expect(initOf(spy, 0).headers["idempotency-key"]).toBe("refund:nonce-1");
    expect(initOf(spy, 1).headers["idempotency-key"]).toBe("refund:nonce-1");
    expect(initOf(spy, 1).body).toBe(initOf(spy, 0).body);
  });
});

describe("status lookups (GET) are retried once", () => {
  it("502 then SUCCEEDED → succeeded", async () => {
    const spy = sequence(
      { status: 502 },
      { status: 200, body: { status: "SUCCEEDED", amount: 10000 } },
    );
    expect(
      await new BeamPaymentProvider(CONFIG).getChargeStatus("ch_1"),
    ).toMatchObject({ ok: true, status: "succeeded", amount: 10000 });
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it("502 twice → ok:false HTTP_502, never `failed`", async () => {
    sequence({ status: 502 });
    expect(
      await new BeamPaymentProvider(CONFIG).getChargeStatus("ch_1"),
    ).toMatchObject({ ok: false, code: "HTTP_502" });
  });

  it("a 404 (payment-link id) is not retried; it falls through to the link lookup", async () => {
    const spy = vi.fn(async (url: string) =>
      url.includes("/payment-links/")
        ? {
            ok: true,
            status: 200,
            json: async () => ({ status: "ACTIVE" }),
          }
        : { ok: false, status: 404, json: async () => null },
    );
    vi.stubGlobal("fetch", spy);
    expect(
      await new BeamPaymentProvider(CONFIG).getChargeStatus("plink_1"),
    ).toMatchObject({ ok: true, status: "pending" });
    expect(spy).toHaveBeenCalledTimes(2);
  });
});

describe("expired / cancelled attempts are failed", () => {
  it("a charge reported EXPIRED / CANCELLED / CANCELED / VOIDED is failed", async () => {
    for (const status of ["EXPIRED", "CANCELLED", "CANCELED", "VOIDED"]) {
      sequence({ status: 200, body: { status } });
      expect(
        await new BeamPaymentProvider(CONFIG).getChargeStatus("ch_1"),
      ).toMatchObject({ ok: true, status: "failed" });
    }
  });

  it("PENDING and unknown statuses stay pending; PAID is not a charge state", async () => {
    for (const status of ["PENDING", "PROCESSING", "", "PAID"]) {
      sequence({ status: 200, body: { status } });
      expect(
        await new BeamPaymentProvider(CONFIG).getChargeStatus("ch_1"),
      ).toMatchObject({ ok: true, status: "pending" });
    }
  });

  it("a CANCELLED payment link is failed", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        url.includes("/payment-links/")
          ? {
              ok: true,
              status: 200,
              json: async () => ({ status: "CANCELLED" }),
            }
          : { ok: false, status: 404, json: async () => null },
      ),
    );
    expect(
      await new BeamPaymentProvider(CONFIG).getChargeStatus("plink_1"),
    ).toMatchObject({ ok: true, status: "failed" });
  });

  it("webhook statuses EXPIRED / CANCELLED normalize to failed", async () => {
    const provider = new BeamPaymentProvider(CONFIG);
    const sign = async (body: string) => {
      const key = await crypto.subtle.importKey(
        "raw",
        new TextEncoder().encode("webhook-key-bytes"),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign"],
      );
      const sig = new Uint8Array(
        await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body)),
      );
      return btoa(String.fromCharCode(...sig));
    };
    for (const status of ["EXPIRED", "cancelled", "Canceled"]) {
      const body = JSON.stringify({ chargeId: "ch_1", status });
      const res = await provider.verifyWebhook(
        body,
        await sign(body),
        "charge.expired",
      );
      expect(res).toMatchObject({ ok: true, status: "failed" });
    }
  });

  it("isDeadBeamStatus", () => {
    expect(isDeadBeamStatus("FAILED")).toBe(true);
    expect(isDeadBeamStatus("expired")).toBe(true);
    expect(isDeadBeamStatus("SUCCEEDED")).toBe(false);
    expect(isDeadBeamStatus("PAID")).toBe(false);
    expect(isDeadBeamStatus(undefined)).toBe(false);
  });
});
