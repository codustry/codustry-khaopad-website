/**
 * Slip providers (mocked, never a real network or credential) and the
 * pure verdict. Response shapes follow the providers' published examples.
 */
import { describe, expect, it, vi } from "vitest";
import {
  createSlipVerifier,
  EasySlipVerifier,
  factsFromEasySlip,
  factsFromSlipOk,
  judgeSlip,
  maskedMatches,
  SlipOkVerifier,
  verifySlip,
  type SlipFacts,
  type SlipVerifier,
} from "./slip-verify";

const EASY = {
  success: true,
  data: {
    isDuplicate: false,
    rawSlip: {
      transRef: "68370160657749I376388B35",
      date: "2026-11-09T14:30:00+07:00",
      amount: { amount: 185.0, local: { amount: 185, currency: "THB" } },
      sender: { account: { name: { th: "ผู้โอน ตัวอย่าง" } } },
      receiver: {
        bank: { id: "014" },
        account: { proxy: { type: "MSISDN", account: "08xxxxxxxx89" } },
      },
    },
  },
};
const SLIPOK = {
  success: true,
  data: {
    success: true,
    transRef: "010092101507665143",
    amount: 185,
    transDate: "20261109",
    transTime: "14:30:00",
    sender: { displayName: "ผู้โอน" },
    receiver: { proxy: { type: "MSISDN", value: "081xxx5689" } },
  },
};
const NOW = new Date("2026-11-09T15:00:00+07:00");

const fakeFetch = (status: number, body: unknown) =>
  vi.fn(
    async () =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      }),
  );

describe("provider responses → facts", () => {
  it("EasySlip / Thunder v2: satang, UTC time, masked receiver; no payer name", () => {
    const f = factsFromEasySlip(EASY)!;
    expect(f).toEqual({
      transRef: "68370160657749I376388B35",
      amountSatang: 18500,
      at: new Date("2026-11-09T07:30:00.000Z"),
      receiverProxy: "08xxxxxxxx89",
      duplicate: false,
    });
    expect(JSON.stringify(f)).not.toContain("ผู้โอน");
  });
  it("SlipOK: Bangkok date + time", () => {
    const f = factsFromSlipOk(SLIPOK)!;
    expect(f.amountSatang).toBe(18500);
    expect(f.at?.toISOString()).toBe("2026-11-09T07:30:00.000Z");
    expect(f.receiverProxy).toBe("081xxx5689");
  });
  it("satang rounding never drifts (185.55 → 18555)", () => {
    const body = structuredClone(EASY);
    body.data.rawSlip.amount.amount = 185.55;
    expect(factsFromEasySlip(body)!.amountSatang).toBe(18555);
  });
  it("errors and junk give no facts", () => {
    expect(factsFromEasySlip({ success: false })).toBeNull();
    expect(factsFromEasySlip(null)).toBeNull();
    expect(factsFromSlipOk({ success: true })).toBeNull();
  });
});

describe("maskedMatches — visible digits only", () => {
  it("matches the shop PromptPay", () => {
    expect(maskedMatches("08xxxxxxxx89", "0812345689")).toBe(true);
    expect(maskedMatches("081xxx5689", "0066812345689")).toBe(true);
    expect(maskedMatches("x-xxxx-xx000-26-7", "0675565000267")).toBe(true);
    expect(maskedMatches("0812345689", "081-234-5689")).toBe(true);
  });
  it("rejects a different account", () => {
    expect(maskedMatches("08xxxxxxxx77", "0812345689")).toBe(false);
    expect(maskedMatches("0812345600", "0812345689")).toBe(false);
  });
  it("cannot tell → does not reject (the caller marks it unchecked)", () => {
    expect(maskedMatches("xxxxxxxxxx", "0812345689")).toBe(true);
    expect(maskedMatches(null, "0812345689")).toBe(true);
  });
});

describe("judgeSlip — exact amount, right receiver, recent", () => {
  const f = factsFromEasySlip(EASY)!;
  const opts = { dueSatang: 18500, shopPromptpayId: "0812345689", now: NOW };
  it("verifies the exact total to the shop's account", () => {
    expect(judgeSlip(f, opts)).toMatchObject({
      status: "verified",
      receiverChecked: true,
    });
  });
  it("short and over are both refused (amount mismatch)", () => {
    expect(judgeSlip(f, { ...opts, dueSatang: 18501 })).toMatchObject({
      status: "rejected",
      reason: "amount_short",
    });
    expect(judgeSlip(f, { ...opts, dueSatang: 18499 })).toMatchObject({
      status: "rejected",
      reason: "amount_over",
    });
    expect(judgeSlip({ ...f, amountSatang: null }, opts)).toMatchObject({
      reason: "amount_short",
    });
  });
  it("refuses money sent to another account (wrong receiver)", () => {
    expect(
      judgeSlip(f, { ...opts, shopPromptpayId: "0899999999" }),
    ).toMatchObject({ status: "rejected", reason: "receiver" });
  });
  it("a hidden receiver is verified but unchecked, never a silent pass", () => {
    expect(judgeSlip({ ...f, receiverProxy: null }, opts)).toMatchObject({
      status: "verified",
      receiverChecked: false,
    });
    expect(judgeSlip(f, { ...opts, shopPromptpayId: null })).toMatchObject({
      status: "verified",
      receiverChecked: false,
    });
  });
  it("refuses an old slip, a future one, and a provider repeat", () => {
    expect(
      judgeSlip(f, { ...opts, now: new Date("2026-11-13T15:00:00+07:00") }),
    ).toMatchObject({ reason: "old" });
    expect(
      judgeSlip(f, { ...opts, now: new Date("2026-11-09T13:00:00+07:00") }),
    ).toMatchObject({ reason: "future" });
    expect(judgeSlip({ ...f, duplicate: true }, opts)).toMatchObject({
      reason: "duplicate",
    });
  });
});

describe("EasySlip / Thunder adapter", () => {
  it("posts the payload with duplicate memory OFF and a bearer key", async () => {
    const fetchImpl = fakeFetch(200, EASY);
    const v = new EasySlipVerifier("easyslip", "test-key", fetchImpl);
    const res = await v.lookup("QR-PAYLOAD");
    expect(res).toMatchObject({
      status: "found",
      facts: { amountSatang: 18500 },
    });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe("https://api.easyslip.com/v2/verify/bank");
    expect((init.headers as Record<string, string>).authorization).toBe(
      "Bearer test-key",
    );
    expect(JSON.parse(init.body as string)).toEqual({
      payload: "QR-PAYLOAD",
      checkDuplicate: false,
    });
  });
  it("Thunder uses its own host", async () => {
    const fetchImpl = fakeFetch(200, EASY);
    await new EasySlipVerifier("thunder", "k", fetchImpl).lookup("p");
    expect((fetchImpl.mock.calls[0] as unknown[])[0]).toBe(
      "https://api.thunder.in.th/v2/verify/bank",
    );
  });
  it("SLIP_NOT_FOUND → not_found; quota / 5xx → unavailable (never rejected)", async () => {
    expect(
      await new EasySlipVerifier(
        "easyslip",
        "k",
        fakeFetch(404, { success: false, error: { code: "SLIP_NOT_FOUND" } }),
      ).lookup("p"),
    ).toEqual({ status: "not_found" });
    expect(
      await new EasySlipVerifier(
        "easyslip",
        "k",
        fakeFetch(403, { success: false, error: { code: "QUOTA_EXCEEDED" } }),
      ).lookup("p"),
    ).toEqual({ status: "unavailable", detail: "easyslip QUOTA_EXCEEDED" });
    expect(
      await new EasySlipVerifier("easyslip", "k", fakeFetch(502, "x")).lookup(
        "p",
      ),
    ).toMatchObject({ status: "unavailable" });
  });
  it("network error and timeout → unavailable", async () => {
    const down = vi.fn(async () => {
      throw new TypeError("fetch failed");
    });
    expect(
      await new EasySlipVerifier("easyslip", "k", down).lookup("p"),
    ).toEqual({ status: "unavailable", detail: "easyslip network error" });
    const slow = vi.fn(async () => {
      const e = new Error("aborted");
      e.name = "AbortError";
      throw e;
    });
    expect(
      await new EasySlipVerifier("easyslip", "k", slow).lookup("p"),
    ).toEqual({ status: "unavailable", detail: "easyslip timeout" });
  });
  it("a provider-flagged repeat is reported as duplicate", async () => {
    const body = structuredClone(EASY);
    body.data.isDuplicate = true;
    expect(
      await new EasySlipVerifier("easyslip", "k", fakeFetch(200, body)).lookup(
        "p",
      ),
    ).toMatchObject({ status: "duplicate" });
  });
});

describe("SlipOK adapter", () => {
  it("posts to the branch URL with log OFF and x-authorization", async () => {
    const fetchImpl = fakeFetch(200, SLIPOK);
    const res = await new SlipOkVerifier("k", "BR 1", fetchImpl).lookup("p");
    expect(res).toMatchObject({ status: "found" });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe("https://api.slipok.com/api/line/apikey/BR%201");
    expect((init.headers as Record<string, string>)["x-authorization"]).toBe(
      "k",
    );
    expect(JSON.parse(init.body as string)).toEqual({ data: "p", log: false });
  });
  it("1012 → duplicate; 1007/1008/1011 → not_found; others → unavailable", async () => {
    const call = (status: number, body: unknown) =>
      new SlipOkVerifier("k", "b", fakeFetch(status, body)).lookup("p");
    expect(await call(400, { code: 1012, data: SLIPOK.data })).toMatchObject({
      status: "duplicate",
    });
    for (const code of [1007, 1008, 1011]) {
      expect(await call(400, { code })).toEqual({ status: "not_found" });
    }
    expect(await call(401, { code: 1002, message: "bad key" })).toEqual({
      status: "unavailable",
      detail: "slipok 1002",
    });
  });
});

describe("createSlipVerifier", () => {
  it("needs a known provider and a key; SlipOK also a branch", () => {
    expect(createSlipVerifier(null)).toBeNull();
    expect(createSlipVerifier({ provider: "easyslip", apiKey: "" })).toBeNull();
    expect(
      createSlipVerifier({ provider: "nope" as never, apiKey: "k" }),
    ).toBeNull();
    expect(createSlipVerifier({ provider: "slipok", apiKey: "k" })).toBeNull();
    expect(createSlipVerifier({ provider: "thunder", apiKey: "k" })?.name).toBe(
      "thunder",
    );
    expect(
      createSlipVerifier({ provider: "slipok", apiKey: "k", branchId: "1" })
        ?.name,
    ).toBe("slipok");
  });
});

describe("verifySlip", () => {
  const facts: SlipFacts = factsFromEasySlip(EASY)!;
  const stub = (lookup: SlipVerifier["lookup"]): SlipVerifier => ({
    name: "easyslip",
    lookup,
  });
  const opts = { dueSatang: 18500, shopPromptpayId: "0812345689", now: NOW };
  it("judges found facts", async () => {
    expect(
      await verifySlip(
        stub(async () => ({ status: "found", facts })),
        "p",
        opts,
      ),
    ).toMatchObject({ status: "verified" });
  });
  it("maps not_found / duplicate to rejections and keeps outages unavailable", async () => {
    expect(
      await verifySlip(
        stub(async () => ({ status: "not_found" })),
        "p",
        opts,
      ),
    ).toMatchObject({ status: "rejected", reason: "not_found" });
    expect(
      await verifySlip(
        stub(async () => ({ status: "duplicate", facts })),
        "p",
        opts,
      ),
    ).toMatchObject({ status: "rejected", reason: "duplicate" });
    expect(
      await verifySlip(
        stub(async () => ({ status: "unavailable", detail: "down" })),
        "p",
        opts,
      ),
    ).toEqual({ status: "unavailable", detail: "down" });
  });
  it("a verifier that throws anyway is unavailable, not a rejection", async () => {
    expect(
      await verifySlip(
        stub(async () => {
          throw new Error("bug");
        }),
        "p",
        opts,
      ),
    ).toEqual({ status: "unavailable", detail: "easyslip error" });
  });
});
