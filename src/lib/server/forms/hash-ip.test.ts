import { describe, expect, it } from "vitest";
import { hashIp, requestIpHash } from "./index";

async function sha256Hex16(s: string) {
  const buf = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(s),
  );
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, 16);
}

describe("hashIp", () => {
  it("keeps the 16-hex-char format", async () => {
    expect(await hashIp("1.2.3.4")).toMatch(/^[0-9a-f]{16}$/);
    expect(await hashIp("1.2.3.4", "secret")).toMatch(/^[0-9a-f]{16}$/);
  });

  it("is keyed: not the plain SHA-256, and different per secret", async () => {
    const keyed = await hashIp("1.2.3.4", "secret-a");
    expect(keyed).not.toBe(await sha256Hex16("1.2.3.4"));
    expect(keyed).not.toBe(await hashIp("1.2.3.4", "secret-b"));
  });

  it("is stable per secret, so rate-limit windows still match", async () => {
    expect(await hashIp("2001:db8::1", "s")).toBe(
      await hashIp("2001:db8::1", "s"),
    );
    expect(await hashIp("1.2.3.4", "s")).not.toBe(await hashIp("1.2.3.5", "s"));
  });

  it("equals HMAC-SHA256 under the HKDF-derived key", async () => {
    const enc = new TextEncoder();
    const base = await crypto.subtle.importKey(
      "raw",
      enc.encode("s"),
      "HKDF",
      false,
      ["deriveBits"],
    );
    const raw = await crypto.subtle.deriveBits(
      {
        name: "HKDF",
        hash: "SHA-256",
        salt: new Uint8Array(0),
        info: enc.encode("khaopad:ip-hash:v1"),
      },
      base,
      256,
    );
    const key = await crypto.subtle.importKey(
      "raw",
      raw,
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const mac = new Uint8Array(
      await crypto.subtle.sign("HMAC", key, enc.encode("1.2.3.4")),
    );
    const hex = Array.from(mac)
      .map((x) => x.toString(16).padStart(2, "0"))
      .join("")
      .slice(0, 16);
    expect(await hashIp("1.2.3.4", "s")).toBe(hex);
  });

  it("requestIpHash tolerates a getClientAddress that throws or is empty", async () => {
    expect(
      await requestIpHash(() => {
        throw new Error("no address");
      }, "s"),
    ).toBeUndefined();
    expect(await requestIpHash(() => "", "s")).toBeUndefined();
    expect(await requestIpHash(() => "1.2.3.4", "s")).toBe(
      await hashIp("1.2.3.4", "s"),
    );
  });
});
