import { describe, expect, it, vi } from "vitest";
import { TURNSTILE_VERIFY_URL, verifyTurnstile } from "./turnstile";

function fakeFetch(reply: unknown, ok = true) {
  return vi.fn(async (_url: string, init?: RequestInit) => {
    void init;
    return new Response(JSON.stringify(reply), { status: ok ? 200 : 500 });
  }) as unknown as typeof fetch & ReturnType<typeof vi.fn>;
}

describe("verifyTurnstile", () => {
  it("posts secret, token and remote ip to siteverify", async () => {
    const f = fakeFetch({ success: true });
    expect(await verifyTurnstile("sec", "tok", "1.2.3.4", f)).toEqual({
      ok: true,
    });
    const [url, init] = (f as unknown as ReturnType<typeof vi.fn>).mock
      .calls[0] as [string, RequestInit];
    expect(url).toBe(TURNSTILE_VERIFY_URL);
    const body = init.body as FormData;
    expect(body.get("secret")).toBe("sec");
    expect(body.get("response")).toBe("tok");
    expect(body.get("remoteip")).toBe("1.2.3.4");
  });

  it("refuses a missing, oversized or rejected token without trusting it", async () => {
    const f = fakeFetch({ success: false });
    expect(await verifyTurnstile("sec", undefined, undefined, f)).toEqual({
      ok: false,
      reason: "missing",
    });
    expect(
      await verifyTurnstile("sec", "x".repeat(3000), undefined, f),
    ).toEqual({ ok: false, reason: "invalid" });
    expect(await verifyTurnstile("sec", "tok", undefined, f)).toEqual({
      ok: false,
      reason: "invalid",
    });
  });

  it("fails closed when siteverify is unreachable", async () => {
    const down = vi.fn(async () => {
      throw new Error("network");
    }) as unknown as typeof fetch;
    expect(await verifyTurnstile("sec", "tok", undefined, down)).toEqual({
      ok: false,
      reason: "unavailable",
    });
    expect(
      await verifyTurnstile("sec", "tok", undefined, fakeFetch({}, false)),
    ).toEqual({ ok: false, reason: "unavailable" });
  });
});
