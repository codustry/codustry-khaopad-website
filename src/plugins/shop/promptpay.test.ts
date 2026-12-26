import { describe, expect, it } from "vitest";
import {
  crc16,
  merchantPayloadWithAmount,
  parseSlipQr,
  parseThaiQr,
  promptpayPayload,
  promptpayTarget,
  maskTail,
  describeMerchantBase,
} from "./promptpay";

describe("crc16 (CCITT-FALSE)", () => {
  it("matches the standard check value", () =>
    expect(crc16("123456789")).toBe("29B1"));
});

describe("promptpayTarget", () => {
  it("normalises a Thai mobile to 0066…", () => {
    expect(promptpayTarget("081-234-5678")).toEqual({
      kind: "phone",
      value: "0066812345678",
    });
    expect(promptpayTarget("+66 81 234 5678")).toEqual({
      kind: "phone",
      value: "0066812345678",
    });
    expect(promptpayTarget("0066812345678")).toEqual({
      kind: "phone",
      value: "0066812345678",
    });
  });
  it("takes a 13-digit tax / national ID and a 15-digit e-wallet", () => {
    expect(promptpayTarget("0675565000267")).toEqual({
      kind: "id",
      value: "0675565000267",
    });
    expect(promptpayTarget("123456789012345")).toEqual({
      kind: "ewallet",
      value: "123456789012345",
    });
  });
  it("rejects anything else", () => {
    expect(promptpayTarget("12345")).toBeNull();
    expect(promptpayTarget("")).toBeNull();
  });
});

describe("promptpayPayload", () => {
  it("builds a one-time QR with the amount and a valid CRC", () => {
    const p = promptpayPayload(
      { kind: "phone", value: "0066812345678" },
      18500,
    );
    expect(p.startsWith("000201010212")).toBe(true);
    expect(p).toContain("29370016A000000677010111011300668123456785303764");
    expect(p).toContain("5406185.00");
    expect(p).toContain("5802TH6304");
    expect(p.slice(-4)).toBe(crc16(p.slice(0, -4)));
  });
  it("is reusable (11) with no amount", () => {
    const p = promptpayPayload({ kind: "id", value: "0675565000267" });
    expect(p.startsWith("000201010211")).toBe(true);
    expect(p).not.toContain("54");
    expect(p).toContain("02130675565000267");
  });
});

describe("parseSlipQr", () => {
  // Published example payload (sending bank 014, transRef 00111222233344ABCD12).
  const SAMPLE = "004100060000010103014022000111222233344ABCD125102TH910417DF";

  it("reads the sending bank and transaction reference", () => {
    expect(parseSlipQr(SAMPLE)).toEqual({
      bank: "014",
      transRef: "00111222233344ABCD12",
      key: "014:00111222233344ABCD12",
    });
  });
  it("upper-cases the ref in the key, so a re-cased QR is the same slip", () => {
    const tlv = (t: string, v: string) =>
      t + String(v.length).padStart(2, "0") + v;
    const qr = (ref: string) =>
      tlv("00", tlv("00", "000001") + tlv("01", "014") + tlv("02", ref)) +
      tlv("51", "TH");
    expect(parseSlipQr(qr("ref000040"))?.key).toBe("014:REF000040");
    expect(parseSlipQr(qr("REF000040"))?.key).toBe("014:REF000040");
  });
  it("rejects a tampered slip (CRC mismatch)", () => {
    expect(parseSlipQr(SAMPLE.replace("ABCD12", "ABCD13"))).toBeNull();
  });
  it("rejects a PromptPay payment QR and junk", () => {
    expect(
      parseSlipQr(
        promptpayPayload({ kind: "phone", value: "0066812345678" }, 1000),
      ),
    ).toBeNull();
    expect(parseSlipQr("hello")).toBeNull();
    expect(parseSlipQr(null)).toBeNull();
  });
});

// ── Uploaded Thai QR ─────────────────────────────────────────────────────────────────────
const t = (id: string, v: string) => id + String(v.length).padStart(2, "0") + v;
const seal = (body: string) => body + "6304" + crc16(body + "6304");
const merchantQr = (
  opts: {
    amount?: string;
    ref2?: string;
    name?: string;
    aid?: string;
    biller?: string;
  } = {},
) =>
  seal(
    t("00", "01") +
      t("01", opts.amount ? "12" : "11") +
      t(
        "30",
        t("00", opts.aid ?? "A000000677010112") +
          t("01", opts.biller ?? "010555012345601") +
          t("02", "KSHOP123") +
          (opts.ref2 ? t("03", opts.ref2) : ""),
      ) +
      t("53", "764") +
      (opts.amount ? t("54", opts.amount) : "") +
      t("58", "TH") +
      t("59", opts.name ?? "EXAMPLE SHOP") +
      t("62", t("07", "T0001")),
  );

describe("parseThaiQr", () => {
  it("reads a PromptPay phone QR back to what the owner would type", () => {
    const r = parseThaiQr(promptpayPayload(promptpayTarget("0812345678")!));
    expect(r).toEqual({
      ok: true,
      qr: {
        kind: "promptpay",
        target: { kind: "phone", value: "0066812345678" },
        promptpayId: "0812345678",
      },
    });
  });
  it("reads tax ID and e-wallet targets, ignoring any amount in the QR", () => {
    const id = parseThaiQr(
      promptpayPayload(promptpayTarget("0105555123456")!, 12345),
    );
    expect(id.ok && id.qr.kind === "promptpay" && id.qr.promptpayId).toBe(
      "0105555123456",
    );
    const w = parseThaiQr(
      promptpayPayload(promptpayTarget("123456789012345")!),
    );
    expect(w.ok && w.qr.kind === "promptpay" && w.qr.target.kind).toBe(
      "ewallet",
    );
  });
  it("reads a merchant (tag 30) QR and keeps every tag except amount and CRC", () => {
    const r = parseThaiQr(merchantQr({ amount: "99.00", ref2: "BRANCH9" }));
    expect(r.ok).toBe(true);
    if (!r.ok || r.qr.kind !== "merchant") throw new Error("expected merchant");
    expect(r.qr).toMatchObject({
      billerId: "010555012345601",
      ref1: "KSHOP123",
      ref2: "BRANCH9",
      merchantName: "EXAMPLE SHOP",
    });
    expect(r.qr.basePayload).not.toContain("5405");
    expect(r.qr.basePayload).not.toContain("6304");
    expect(r.qr.basePayload).toContain("010211");
    expect(r.qr.basePayload).toContain(t("62", t("07", "T0001")));
  });
  it("refuses a tampered QR", () => {
    const good = merchantQr();
    const bad =
      good.slice(0, -10) +
      (good.slice(-10, -9) === "A" ? "B" : "A") +
      good.slice(-9);
    expect(parseThaiQr(bad)).toEqual({ ok: false, reason: "bad_crc" });
  });
  it("refuses junk, a slip QR, a foreign QR and unknown schemes", () => {
    expect(parseThaiQr("https://example.com")).toEqual({
      ok: false,
      reason: "not_thai_qr",
    });
    expect(parseThaiQr("")).toEqual({ ok: false, reason: "not_thai_qr" });
    expect(
      parseThaiQr(
        seal(
          t("00", "01") +
            t("01", "11") +
            t("29", t("00", "A000000677010111") + t("01", "0066812345678")) +
            t("53", "840") +
            t("58", "US"),
        ),
      ).ok,
    ).toBe(false);
    expect(parseThaiQr(merchantQr({ aid: "A000000677019999" }))).toEqual({
      ok: false,
      reason: "unsupported",
    });
    expect(parseThaiQr(merchantQr({ biller: "123" }))).toEqual({
      ok: false,
      reason: "unsupported",
    });
    expect(
      parseThaiQr(
        seal(t("00", "01") + t("01", "11") + t("53", "764") + t("58", "TH")),
      ),
    ).toEqual({ ok: false, reason: "unsupported" });
  });
});

describe("merchantPayloadWithAmount", () => {
  const base = (() => {
    const r = parseThaiQr(merchantQr({ amount: "5.00" }));
    if (!r.ok || r.qr.kind !== "merchant") throw new Error("setup");
    return r.qr.basePayload;
  })();
  it.each([
    [50, "0.50"],
    [100025, "1000.25"],
    [9999999, "99999.99"],
  ])(
    "puts %i satang in as %s, one-time, with a valid CRC, keeping the merchant",
    (minor, baht) => {
      const p = merchantPayloadWithAmount(base, minor)!;
      expect(p).toContain(t("54", baht));
      expect(p).toContain("010212");
      const again = parseThaiQr(p);
      expect(
        again.ok && again.qr.kind === "merchant" && again.qr.billerId,
      ).toBe("010555012345601");
      expect(
        again.ok && again.qr.kind === "merchant" && again.qr.basePayload,
      ).toBe(base);
    },
  );
  it("is reusable with no amount", () => {
    const p = merchantPayloadWithAmount(base, null)!;
    expect(p).toContain("010211");
    expect(p).not.toMatch(/54\d\d\d/);
    expect(parseThaiQr(p).ok).toBe(true);
  });
  it("refuses a stored value that is not a merchant base", () => {
    expect(
      merchantPayloadWithAmount(
        promptpayPayload(promptpayTarget("0812345678")!),
        100,
      ),
    ).toBeNull();
    expect(merchantPayloadWithAmount(merchantQr(), 100)).toBeNull(); // still has its CRC
    expect(merchantPayloadWithAmount("junk", 100)).toBeNull();
    expect(merchantPayloadWithAmount(null, 100)).toBeNull();
  });
});

describe("maskTail / describeMerchantBase", () => {
  it("masks numbers except the last 4", () => {
    expect(maskTail("0812345678")).toBe("••••••5678");
    expect(maskTail("010555012345601")).toBe("••••••5601");
    expect(maskTail("123")).toBe("123");
  });
  it("reads a stored base back for display, null for junk", () => {
    const r = parseThaiQr(merchantQr());
    if (!r.ok || r.qr.kind !== "merchant") throw new Error("setup");
    expect(describeMerchantBase(r.qr.basePayload)).toMatchObject({
      billerId: "010555012345601",
      merchantName: "EXAMPLE SHOP",
    });
    expect(describeMerchantBase("junk")).toBeNull();
    expect(describeMerchantBase(null)).toBeNull();
  });
});

// ── Golden payloads ───────────────────────────────────────────────────────────
// Computed independently of this module: Python's stdlib
// `binascii.crc_hqx(payload, 0xFFFF)` (CRC-16/CCITT-FALSE) over the
// EMVCo TLV layout. A change in field order, length encoding, amount
// formatting or CRC breaks these byte-for-byte.
describe("golden payloads", () => {
  it.each([
    [
      "phone, no amount",
      "0812345678",
      null,
      "00020101021129370016A0000006770101110113006681234567853037645802TH6304823E",
    ],
    [
      "phone, 185.00",
      "081-234-5678",
      18500,
      "00020101021229370016A0000006770101110113006681234567853037645406185.005802TH630450C3",
    ],
    [
      "tax ID, no amount",
      "0105555123456",
      null,
      "00020101021129370016A0000006770101110213010555512345653037645802TH6304C1DE",
    ],
    [
      "tax ID, 1.00",
      "0105555123456",
      100,
      "00020101021229370016A00000067701011102130105555123456530376454041.005802TH63042589",
    ],
    [
      "e-wallet, 42.50",
      "004999000288505",
      4250,
      "00020101021229390016A00000067701011103150049990002885055303764540542.505802TH6304EE41",
    ],
    [
      "phone, 0.01",
      "+66 89 999 9999",
      1,
      "00020101021229370016A00000067701011101130066899999999530376454040.015802TH6304605B",
    ],
  ])("%s", (_label, id, amount, expected) => {
    expect(promptpayPayload(promptpayTarget(id)!, amount)).toBe(expected);
  });

  // Third-party layout (country tag 58 before currency 53), as some
  // generators emit: our CRC agrees and the reader accepts it.
  it.each([
    [
      "00020101021129370016A000000677010111011300668123456785802TH530376463045D82",
      "0812345678",
    ],
    [
      "00020101021229370016A000000677010111011300668123456785802TH53037645406422.006304303B",
      "0812345678",
    ],
    [
      "00020101021129370016A000000677010111021312345678901235802TH53037646304EC40",
      "1234567890123",
    ],
  ])("reads %s", (payload, promptpayId) => {
    expect(crc16(payload.slice(0, -4))).toBe(payload.slice(-4));
    const r = parseThaiQr(payload);
    expect(r.ok && r.qr.kind === "promptpay" && r.qr.promptpayId).toBe(
      promptpayId,
    );
  });

  it("amounts are formatted from integer satang without float drift", () => {
    for (const satang of [1, 10, 99, 100, 101, 1999, 123456789]) {
      const p = promptpayPayload(promptpayTarget("0812345678")!, satang);
      const baht = `${Math.floor(satang / 100)}.${String(satang % 100).padStart(2, "0")}`;
      expect(p).toContain("54" + String(baht.length).padStart(2, "0") + baht);
    }
  });
});
