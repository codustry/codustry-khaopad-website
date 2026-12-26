import { describe, expect, it, vi } from "vitest";

/**
 * The page_view hook runs AFTER resolve(), when SvelteKit has replaced
 * `cookies.set` with a thrower. Minting the cart cookie there threw on
 * every cookieless visit and the view was silently dropped.
 */
vi.mock("$plugins/shop/cart-cookie", () => ({
  readCartSession: (c: { get(n: string): string | undefined }) => {
    const v = c.get("khaopad_shop_cart");
    return v && v.length >= 12 ? v : null;
  },
}));

const track = vi.fn(async () => {});
vi.mock("$lib/server/analytics/track", async (orig) => ({
  ...(await orig<typeof import("$lib/server/analytics/track")>()),
  track,
}));

const { analyticsPageViewHook } = await import("./page-view-hook");

type HookArgs = Parameters<typeof analyticsPageViewHook>[0];

function run(opts: { cookie?: string; path?: string; status?: number }) {
  let resolved = false;
  const waitUntil = vi.fn();
  const cookies = {
    get: (n: string) => (n === "khaopad_shop_cart" ? opts.cookie : undefined),
    set: () => {
      if (resolved) {
        throw new Error(
          "Cannot use `cookies.set(...)` after the response has been generated",
        );
      }
    },
  };
  const url = new URL(`https://site.example${opts.path ?? "/en"}`);
  const event = {
    url,
    request: new Request(url),
    cookies,
    locals: { surface: "www", platformReady: true, user: null, locale: "en" },
    platform: { env: { DB: {} }, context: { waitUntil } },
  };
  const resolve = async () => {
    resolved = true;
    return new Response("ok", { status: opts.status ?? 200 });
  };
  return {
    waitUntil,
    result: analyticsPageViewHook({
      event,
      resolve,
    } as unknown as HookArgs),
  };
}

describe("analyticsPageViewHook", () => {
  it("records a page view for a cookieless visitor, under waitUntil", async () => {
    track.mockClear();
    const { result, waitUntil } = run({});
    const res = await result;
    expect(res.status).toBe(200);
    expect(track).toHaveBeenCalledTimes(1);
    const [, name, , ctx] = track.mock.calls[0] as unknown as [
      unknown,
      string,
      unknown,
      { sessionId: string; path: string },
    ];
    expect(name).toBe("page_view");
    expect(ctx.sessionId).toBe("anonymous");
    expect(ctx.path).toBe("/en");
    expect(waitUntil).toHaveBeenCalledTimes(1);
    // No cookie was planted.
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  it("reuses an existing cart cookie as the session id", async () => {
    track.mockClear();
    await run({ cookie: "abcdefghijklmnop" }).result;
    const ctx = (track.mock.calls[0] as unknown[])[3] as { sessionId: string };
    expect(ctx.sessionId).toBe("abcdefghijklmnop");
  });

  it("skips errors, redirects, API and data requests", async () => {
    track.mockClear();
    await run({ status: 404 }).result;
    await run({ status: 302 }).result;
    await run({ path: "/api/public/pages" }).result;
    await run({ path: "/en/blog/__data.json" }).result;
    expect(track).not.toHaveBeenCalled();
  });
});
