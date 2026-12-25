/**
 * Promotions contract §7, the calls Khao Pad makes to Tonbab: the bytes,
 * headers and signature must equal contracts/connectors/fixtures/
 * central-reserve.*, and every answer class (ok, used, refused,
 * unreachable, timeout) maps to the outcome the checkout relies on.
 */
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
  FIXTURES_DIR,
  TEST_WEBHOOK_SECRET,
} from "../../../../contracts/connectors/gen-promotions";
import {
  commitCentral,
  idempotencyKey,
  releaseCentral,
  reserveCentral,
  type CentralConfig,
} from "./tonbab-promotions";

const fixture = (name: string) => readFileSync(FIXTURES_DIR + name, "utf8");
const headersOf = (name: string) =>
  JSON.parse(fixture(`central-reserve.${name}.headers.json`)) as Record<
    string,
    string
  >;

const cfg: CentralConfig = {
  connectorId: "con_tonbab01",
  baseUrl: "https://tonbab.example",
  token: "tok_test_0123456789abcdef",
  signingSecret: TEST_WEBHOOK_SECRET,
  channelStoreId: "cs_khaopad_main",
};

type Call = { url: string; init: RequestInit };

function mockFetch(status: number, body: string | null) {
  const calls: Call[] = [];
  const impl = vi.fn(
    async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} });
      return new Response(body, {
        status,
        headers: { "content-type": "application/json" },
      });
    },
  ) as unknown as typeof fetch;
  return { impl, calls };
}

function expectSigned(call: Call, name: string) {
  const want = headersOf(name);
  const h = call.init.headers as Record<string, string>;
  const body = String(call.init.body);
  expect(call.url).toBe(cfg.baseUrl + want._path);
  expect(call.init.method).toBe("POST");
  expect(body + "\n").toBe(fixture(`central-reserve.${name}.request.json`));
  expect(h["idempotency-key"]).toBe(want["Idempotency-Key"]);
  expect(h.authorization).toBe(`Bearer ${cfg.token}`);
  expect(h["content-type"]).toBe("application/json");
  expect(h["user-agent"]).toBe(want["User-Agent"]);
  const m = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(h["khaopad-signature"]);
  expect(m).not.toBeNull();
  const mac = createHmac("sha256", TEST_WEBHOOK_SECRET)
    .update(`${m![1]}.${body}`)
    .digest("hex");
  expect(m![2]).toBe(mac);
  expect(call.init.redirect).toBe("error");
}

const reserveInput = {
  orderId: "ord_Gw7d2a",
  code: "NY-7KQ2M9TA",
  customer: { email: "nida@example.com", phone: "+66812345678" },
  amountSatang: 20000,
  ttlSeconds: 172800,
};

describe("reserve", () => {
  it("sends the fixture bytes, signed, and returns the reservation", async () => {
    const { impl, calls } = mockFetch(
      200,
      fixture("central-reserve.reserve.response.json"),
    );
    const r = await reserveCentral(cfg, reserveInput, impl);
    expect(r).toEqual({
      ok: true,
      reservationId: "rsv_8KQ2",
      expiresAt: "2026-12-27T10:13:20Z",
    });
    expect(calls).toHaveLength(1);
    expectSigned(calls[0], "reserve");
    expect(idempotencyKey("con_tonbab01", "ord_Gw7d2a", "NY-7KQ2M9TA")).toBe(
      headersOf("reserve")["Idempotency-Key"],
    );
  });

  it("409 code_used refuses the code", async () => {
    const { impl } = mockFetch(
      409,
      fixture("central-reserve.reserve.code_used.response.json"),
    );
    expect(await reserveCentral(cfg, reserveInput, impl)).toMatchObject({
      ok: false,
      reason: "code_used",
    });
  });

  it("another 4xx is a refusal, not 'unreachable'", async () => {
    const { impl } = mockFetch(
      422,
      JSON.stringify({ error: { code: "not_your_code" } }),
    );
    expect(await reserveCentral(cfg, reserveInput, impl)).toMatchObject({
      ok: false,
      reason: "rejected",
    });
  });

  it.each([500, 503, 429])(
    "HTTP %i is unreachable (fail closed)",
    async (status) => {
      const { impl } = mockFetch(status, "");
      expect(await reserveCentral(cfg, reserveInput, impl)).toMatchObject({
        ok: false,
        reason: "unreachable",
      });
    },
  );

  it("a 2xx without reservation_id is unreachable, never a silent ok", async () => {
    const { impl } = mockFetch(200, "{}");
    expect(await reserveCentral(cfg, reserveInput, impl)).toMatchObject({
      ok: false,
      reason: "unreachable",
    });
  });

  it("a network error is unreachable", async () => {
    const impl = vi.fn(async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    expect(await reserveCentral(cfg, reserveInput, impl)).toMatchObject({
      ok: false,
      reason: "unreachable",
      detail: "fetch failed",
    });
  });

  it("gives up after 1.5 s", async () => {
    const impl = vi.fn(
      (_url: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(new DOMException("aborted", "AbortError")),
          );
        }),
    ) as unknown as typeof fetch;
    const started = Date.now();
    const r = await reserveCentral(cfg, reserveInput, impl);
    const took = Date.now() - started;
    expect(r).toMatchObject({ ok: false, reason: "unreachable" });
    expect(took).toBeGreaterThanOrEqual(1400);
    expect(took).toBeLessThan(3000);
  });

  it("no signing secret: no signature header (Tonbab then refuses)", async () => {
    const { impl, calls } = mockFetch(
      200,
      fixture("central-reserve.reserve.response.json"),
    );
    await reserveCentral({ ...cfg, signingSecret: null }, reserveInput, impl);
    expect(
      (calls[0].init.headers as Record<string, string>)["khaopad-signature"],
    ).toBeUndefined();
  });
});

describe("commit and release", () => {
  const commitInput = {
    reservationId: "rsv_8KQ2",
    orderId: "ord_Gw7d2a",
    code: "NY-7KQ2M9TA",
    amountSatang: 20000,
  };
  const releaseInput = {
    reservationId: "rsv_8KQ2",
    orderId: "ord_Gw7d2a",
    code: "NY-7KQ2M9TA",
    reason: "expired",
  };

  it("commit sends the fixture bytes; 2xx and already_committed are done", async () => {
    const ok = mockFetch(200, fixture("central-reserve.commit.response.json"));
    expect(await commitCentral(cfg, commitInput, ok.impl)).toMatchObject({
      done: true,
    });
    expectSigned(ok.calls[0], "commit");
    const again = mockFetch(
      409,
      fixture("central-reserve.commit.already.response.json"),
    );
    expect(await commitCentral(cfg, commitInput, again.impl)).toEqual({
      done: true,
      detail: "already_committed",
    });
  });

  it("5xx and network errors retry; another 4xx is a conflict for a person", async () => {
    expect(
      await commitCentral(cfg, commitInput, mockFetch(502, "").impl),
    ).toMatchObject({ done: false, retryable: true });
    expect(
      await commitCentral(
        cfg,
        commitInput,
        mockFetch(400, JSON.stringify({ error: { code: "bad" } })).impl,
      ),
    ).toMatchObject({ done: false, retryable: false });
  });

  it("release sends the fixture bytes; 404 and already_released are done", async () => {
    const ok = mockFetch(200, fixture("central-reserve.release.response.json"));
    expect(await releaseCentral(cfg, releaseInput, ok.impl)).toMatchObject({
      done: true,
    });
    expectSigned(ok.calls[0], "release");
    expect(
      await releaseCentral(cfg, releaseInput, mockFetch(404, "").impl),
    ).toEqual({ done: true, detail: "not_found" });
    expect(
      await releaseCentral(
        cfg,
        releaseInput,
        mockFetch(409, JSON.stringify({ error: { code: "already_released" } }))
          .impl,
      ),
    ).toEqual({ done: true, detail: "already_released" });
  });
});
