/**
 * Thai QR / PromptPay payloads (EMVCo merchant-presented mode).
 *
 * Adapted from Tonbab's `src/lib/shared/promptpay.ts` (same functions,
 * same behaviour); see PAYMENTS-COMPARE PR 4. Pure: no I/O.
 *
 *  - promptpayPayload(): the payload for a PromptPay target (phone,
 *    national or tax ID, e-wallet) with the exact amount, so the
 *    customer's bank app pre-fills it.
 *  - parseThaiQr() / merchantPayloadWithAmount(): read an uploaded
 *    Thai QR (tag 29 PromptPay or tag 30 bill payment) and re-amount it.
 *  - parseSlipQr(): reads the mini-QR on Thai bank transfer slips. It
 *    proves the QR is well formed, NOT that money arrived.
 *
 * All CRCs are CRC-16/CCITT-FALSE (poly 0x1021, init 0xFFFF) over the
 * payload up to and including the CRC tag's id and length.
 */
export function crc16(payload: string): string {
  let crc = 0xffff;
  for (let i = 0; i < payload.length; i++) {
    crc ^= payload.charCodeAt(i) << 8;
    for (let b = 0; b < 8; b++)
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc.toString(16).toUpperCase().padStart(4, "0");
}

const tlv = (id: string, value: string) =>
  id + String(value.length).padStart(2, "0") + value;

export type PromptPayTarget = {
  kind: "phone" | "id" | "ewallet";
  value: string;
};

/**
 * Normalise what the owner typed: a Thai mobile (0812345678 / +66812345678),
 * a 13-digit national/tax ID, or a 15-digit e-wallet ID. null if none of those.
 */
export function promptpayTarget(
  raw: string | null | undefined,
): PromptPayTarget | null {
  const d = String(raw ?? "").replace(/[^0-9]/g, "");
  if (/^0[0-9]{9}$/.test(d))
    return { kind: "phone", value: "0066" + d.slice(1) };
  if (/^66[0-9]{9}$/.test(d)) return { kind: "phone", value: "00" + d };
  if (/^0066[0-9]{9}$/.test(d)) return { kind: "phone", value: d }; // 13 digits, but a phone
  if (/^[0-9]{13}$/.test(d)) return { kind: "id", value: d };
  if (/^[0-9]{15}$/.test(d)) return { kind: "ewallet", value: d };
  return null;
}

/** PromptPay QR payload for `target`, with the amount when given (satang > 0). */
export function promptpayPayload(
  target: PromptPayTarget,
  amountMinor?: number | null,
): string {
  const sub =
    target.kind === "phone" ? "01" : target.kind === "id" ? "02" : "03";
  const merchant = tlv("00", "A000000677010111") + tlv(sub, target.value);
  const withAmount = !!amountMinor && amountMinor > 0;
  let p =
    tlv("00", "01") +
    tlv("01", withAmount ? "12" : "11") + // 12 = one-time (dynamic), 11 = reusable
    tlv("29", merchant) +
    tlv("53", "764") + // THB
    (withAmount ? tlv("54", (amountMinor! / 100).toFixed(2)) : "") +
    tlv("58", "TH");
  p += "6304";
  return p + crc16(p);
}

/** Parse a flat TLV string; null when malformed. */
function parseTlv(s: string): Map<string, string> | null {
  const out = new Map<string, string>();
  let i = 0;
  while (i < s.length) {
    if (i + 4 > s.length) return null;
    const id = s.slice(i, i + 2);
    const len = Number(s.slice(i + 2, i + 4));
    if (!/^[0-9]{2}$/.test(s.slice(i + 2, i + 4)) || i + 4 + len > s.length)
      return null;
    out.set(id, s.slice(i + 4, i + 4 + len));
    i += 4 + len;
  }
  return out;
}

/**
 * `key` is `<bank>:<TRANSREF>` with the ref upper-cased: banks print refs
 * in one case, so a re-cased ref is the same transfer and must not slip
 * past the duplicate check (see slip-service.server.ts).
 */
export type SlipQr = { bank: string; transRef: string; key: string };

/**
 * Read a Thai bank slip's mini-QR. Layout: tag 00 = { 00 API id, 01 sending
 * bank (3 digits), 02 transaction reference }, 51 = "TH", 91 = CRC.
 * Returns null for anything else (including a PromptPay payment QR).
 */
export function parseSlipQr(raw: string | null | undefined): SlipQr | null {
  const s = String(raw ?? "").trim();
  const top = parseTlv(s);
  if (!top) return null;
  const inner = top.get("00");
  if (!inner || top.get("51") !== "TH") return null;
  const crc = top.get("91");
  if (crc) {
    const at = s.lastIndexOf("9104");
    if (at < 0 || crc16(s.slice(0, at + 4)) !== crc.toUpperCase()) return null;
  }
  const sub = parseTlv(inner);
  const bank = sub?.get("01") ?? "";
  const transRef = sub?.get("02") ?? "";
  if (!/^[0-9]{3}$/.test(bank) || !/^[0-9A-Za-z]{6,40}$/.test(transRef))
    return null;
  return { bank, transRef, key: `${bank}:${transRef.toUpperCase()}` };
}

// ── Read an uploaded Thai QR and regenerate it ─────────────────────────

/** What an uploaded Thai QR pays to. */
export type ThaiQr =
  | {
      /** Tag 29: PromptPay credit transfer to a phone / national or tax ID / e-wallet. */
      kind: "promptpay";
      target: PromptPayTarget;
      /** What to save as promptpay_id (as if the owner typed it). */
      promptpayId: string;
    }
  | {
      /** Tag 30: bill payment to a merchant (K SHOP, bank shop QRs, SCB merchant…). */
      kind: "merchant";
      billerId: string;
      ref1: string | null;
      ref2: string | null;
      merchantName: string | null;
      /** The QR with its amount and CRC removed: what we store and later re-amount. */
      basePayload: string;
    };

export type ThaiQrRefusal = "not_thai_qr" | "bad_crc" | "unsupported";

const AID_CREDIT_TRANSFER = "A000000677010111";
const AID_BILL_PAYMENT = "A000000677010112";
/** Longest payload we keep (the DB CHECK matches). */
export const THAI_QR_MAX = 512;

/** Rebuild a TLV string from tags, sorted by tag id (EMVCo order, 00 first). */
function buildTlv(tags: Map<string, string>): string {
  return [...tags.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([id, v]) => tlv(id, v))
    .join("");
}

/** Top-level tags of a Thai QR whose CRC (tag 63) checks out; the CRC tag is dropped. */
function verifiedTags(
  raw: string,
): { tags: Map<string, string> } | { refusal: ThaiQrRefusal } {
  const s = raw.trim();
  if (s.length < 20 || s.length > THAI_QR_MAX || !s.startsWith("000201"))
    return { refusal: "not_thai_qr" };
  const tags = parseTlv(s);
  if (!tags) return { refusal: "not_thai_qr" };
  const crc = tags.get("63");
  if (
    !crc ||
    !s.endsWith("6304" + crc) ||
    crc16(s.slice(0, -4)) !== crc.toUpperCase()
  )
    return { refusal: "bad_crc" };
  if (tags.get("53") !== "764" || tags.get("58") !== "TH")
    return { refusal: "not_thai_qr" };
  tags.delete("63");
  return { tags };
}

/**
 * Read the text of an uploaded QR (decoded in the browser). Accepts a Thai QR
 * paying by PromptPay (tag 29) or by bill payment to a merchant (tag 30);
 * anything else is refused. Any amount already in the QR is ignored: the shop
 * puts the order's own amount in when it shows the QR.
 */
export function parseThaiQr(
  raw: string | null | undefined,
): { ok: true; qr: ThaiQr } | { ok: false; reason: ThaiQrRefusal } {
  const v = verifiedTags(String(raw ?? ""));
  if ("refusal" in v) return { ok: false, reason: v.refusal };
  const { tags } = v;

  const bill = tags.get("30");
  if (bill) {
    const sub = parseTlv(bill);
    const billerId = sub?.get("01") ?? "";
    if (
      !sub ||
      sub.get("00") !== AID_BILL_PAYMENT ||
      !/^[0-9]{15}$/.test(billerId)
    )
      return { ok: false, reason: "unsupported" };
    const base = new Map(tags);
    base.delete("54");
    base.set("01", "11");
    return {
      ok: true,
      qr: {
        kind: "merchant",
        billerId,
        ref1: sub.get("02") || null,
        ref2: sub.get("03") || null,
        merchantName: tags.get("59") || null,
        basePayload: buildTlv(base),
      },
    };
  }

  const transfer = tags.get("29");
  if (transfer) {
    const sub = parseTlv(transfer);
    if (!sub || sub.get("00") !== AID_CREDIT_TRANSFER)
      return { ok: false, reason: "unsupported" };
    const phone = sub.get("01");
    const id = sub.get("02");
    const wallet = sub.get("03");
    const typed =
      phone && /^0066[0-9]{9}$/.test(phone)
        ? "0" + phone.slice(4)
        : id && /^[0-9]{13}$/.test(id)
          ? id
          : wallet && /^[0-9]{15}$/.test(wallet)
            ? wallet
            : null;
    const target = promptpayTarget(typed);
    if (!typed || !target) return { ok: false, reason: "unsupported" };
    return { ok: true, qr: { kind: "promptpay", target, promptpayId: typed } };
  }

  return { ok: false, reason: "unsupported" };
}

/**
 * A stored merchant QR (basePayload from parseThaiQr) with the order's amount:
 * tag 01 = 12 (one-time) and tag 54 set, every other tag unchanged, new CRC.
 * No amount → reusable (11). null if the stored text is not a valid base.
 */
export function merchantPayloadWithAmount(
  basePayload: string | null | undefined,
  amountMinor?: number | null,
): string | null {
  const s = String(basePayload ?? "").trim();
  if (!s.startsWith("000201") || s.length > THAI_QR_MAX) return null;
  const tags = parseTlv(s);
  if (!tags || !tags.get("30") || tags.has("63")) return null;
  const withAmount = !!amountMinor && amountMinor > 0;
  tags.set("01", withAmount ? "12" : "11");
  if (withAmount) tags.set("54", (amountMinor! / 100).toFixed(2));
  else tags.delete("54");
  const p = buildTlv(tags) + "6304";
  return p + crc16(p);
}

/** Mask a number for display, keeping the last 4 digits. */
export function maskTail(v: string): string {
  return v.length <= 4
    ? v
    : "•".repeat(Math.min(v.length - 4, 6)) + v.slice(-4);
}

/** A stored merchant base (tag 30, no amount) read back for display; null if invalid. */
export function describeMerchantBase(
  basePayload: string | null | undefined,
): Extract<ThaiQr, { kind: "merchant" }> | null {
  const full = merchantPayloadWithAmount(basePayload, null);
  const r = full ? parseThaiQr(full) : null;
  return r?.ok && r.qr.kind === "merchant" ? r.qr : null;
}
