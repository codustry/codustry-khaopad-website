import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_TOLERANCE_SECONDS,
  parseSignatureHeaderV2,
  signatureHeaderV2,
  verifySignatureV2,
} from "./signature";

const SECRET = "whsec_test_secret";
const BODY = JSON.stringify({
  eventId: "e1",
  event: "order.paid",
  data: { a: 1 },
});
const T = 1_800_000_000;

/** Independent reference implementation (Node crypto, not WebCrypto). */
const reference = (t: number, body = BODY, secret = SECRET) =>
  `t=${t},v1=${createHmac("sha256", secret).update(`${t}.${body}`).digest("hex")}`;

describe("signatureHeaderV2", () => {
  it("matches the reference HMAC of `<t>.<body>` with the UTF-8 secret", async () => {
    expect(await signatureHeaderV2(SECRET, BODY, T)).toBe(reference(T));
  });

  it("signs non-ASCII bodies over their UTF-8 bytes", async () => {
    const thai = JSON.stringify({ name: "ข้าวผัด" });
    expect(await signatureHeaderV2(SECRET, thai, T)).toBe(reference(T, thai));
  });
});

describe("parseSignatureHeaderV2", () => {
  it("parses t and one or more v1 entries, ignoring unknown keys", () => {
    const a = "a".repeat(64);
    const b = "B".repeat(64);
    expect(parseSignatureHeaderV2(`t=${T},v1=${a},v0=zz,v1=${b}`)).toEqual({
      t: T,
      v1: [a, b.toLowerCase()],
    });
  });

  it.each([
    ["", null],
    ["v1=" + "a".repeat(64), null],
    [`t=${T}`, null],
    [`t=abc,v1=${"a".repeat(64)}`, null],
    [`t=${T},v1=short`, null],
  ])("returns null for %j", (header, expected) => {
    expect(parseSignatureHeaderV2(header)).toBe(expected);
  });
});

describe("verifySignatureV2", () => {
  it("accepts a valid signature inside the window", async () => {
    const r = await verifySignatureV2(SECRET, BODY, reference(T), {
      now: T + 10,
    });
    expect(r).toEqual({ ok: true, t: T });
  });

  it("accepts at exactly the tolerance, rejects one second past it, both directions", async () => {
    const h = reference(T);
    const tol = DEFAULT_TOLERANCE_SECONDS;
    expect(
      (await verifySignatureV2(SECRET, BODY, h, { now: T + tol })).ok,
    ).toBe(true);
    expect(
      (await verifySignatureV2(SECRET, BODY, h, { now: T - tol })).ok,
    ).toBe(true);
    expect(
      await verifySignatureV2(SECRET, BODY, h, { now: T + tol + 1 }),
    ).toEqual({
      ok: false,
      code: "STALE_SIGNATURE",
    });
    expect(
      await verifySignatureV2(SECRET, BODY, h, { now: T - tol - 1 }),
    ).toEqual({
      ok: false,
      code: "STALE_SIGNATURE",
    });
  });

  it("rejects a changed body, a changed timestamp and a wrong secret", async () => {
    const h = reference(T);
    const opts = { now: T };
    expect((await verifySignatureV2(SECRET, BODY + " ", h, opts)).ok).toBe(
      false,
    );
    expect(
      (
        await verifySignatureV2(
          SECRET,
          BODY,
          h.replace(`t=${T}`, `t=${T + 1}`),
          opts,
        )
      ).ok,
    ).toBe(false);
    expect((await verifySignatureV2("other", BODY, h, opts)).ok).toBe(false);
  });

  it("accepts when any one of several v1 entries matches (secret rotation)", async () => {
    const good = reference(T).split("v1=")[1];
    const header = `t=${T},v1=${"0".repeat(64)},v1=${good}`;
    expect((await verifySignatureV2(SECRET, BODY, header, { now: T })).ok).toBe(
      true,
    );
  });

  it("reports missing and malformed headers distinctly", async () => {
    expect(await verifySignatureV2(SECRET, BODY, null)).toEqual({
      ok: false,
      code: "MISSING_SIGNATURE",
    });
    expect(await verifySignatureV2(SECRET, BODY, "garbage")).toEqual({
      ok: false,
      code: "MALFORMED_SIGNATURE",
    });
  });
});

describe("shared connector contract test vector", () => {
  it("verifies webhook.order.paid with Khaopad-Signature", async () => {
    const dir = new URL(
      "../../../../contracts/connectors/fixtures/",
      import.meta.url,
    ).pathname;
    const raw = readFileSync(
      `${dir}webhook.order.paid.body.json`,
      "utf8",
    ).replace(/\n$/, "");
    const h = JSON.parse(
      readFileSync(`${dir}webhook.order.paid.headers.json`, "utf8"),
    ) as {
      "Khaopad-Signature": string;
      _test: { secret: string; t: number };
    };
    expect(await signatureHeaderV2(h._test.secret, raw, h._test.t)).toBe(
      h["Khaopad-Signature"],
    );
    expect(
      (
        await verifySignatureV2(h._test.secret, raw, h["Khaopad-Signature"], {
          now: h._test.t,
        })
      ).ok,
    ).toBe(true);
  });
});
