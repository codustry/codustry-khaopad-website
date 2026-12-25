import { describe, expect, it, vi } from "vitest";
import {
  stripTrackingParams,
  trackingParamCacheHook,
  TRACKED_HIT_CACHE_CONTROL,
} from "./tracking-params";

describe("stripTrackingParams", () => {
  it("removes utm_*, fbclid and gclid and keeps everything else", () => {
    const out = stripTrackingParams(
      new URL(
        "https://s.example/en/products/a?variant=M&utm_source=fb&utm_campaign=x&fbclid=1&gclid=2",
      ),
    );
    expect(out?.toString()).toBe("https://s.example/en/products/a?variant=M");
  });

  it("returns null when there is nothing to strip", () => {
    expect(
      stripTrackingParams(new URL("https://s.example/en?page=2")),
    ).toBeNull();
  });
});

describe("trackingParamCacheHook", () => {
  const cached = () =>
    new Response("<html>cached</html>", {
      headers: { "cache-control": "public, max-age=60, s-maxage=300" },
    });

  function run(
    href: string,
    opts: {
      cookie?: string;
      user?: boolean;
      hit?: boolean;
      method?: string;
    } = {},
  ) {
    const match = vi.fn(async () =>
      opts.hit === false ? undefined : cached(),
    );
    const resolve = vi.fn(async () => new Response("rendered"));
    const headers: Record<string, string> = {};
    if (opts.cookie) headers.cookie = opts.cookie;
    const event = {
      request: new Request(href, { method: opts.method ?? "GET", headers }),
      url: new URL(href),
      locals: { surface: "www", user: opts.user ? { id: "u" } : null },
      platform: { caches: { default: { match } } },
    };
    return {
      match,
      resolve,
      result: trackingParamCacheHook({
        event: event as never,
        resolve: resolve as never,
      }),
    };
  }

  it("answers an ad click from the clean URL's cache entry", async () => {
    const { match, resolve, result } = run(
      "https://s.example/en/products/a?utm_source=fb&fbclid=abc",
    );
    const res = await result;
    expect(await res.text()).toBe("<html>cached</html>");
    expect(res.headers.get("cache-control")).toBe(TRACKED_HIT_CACHE_CONTROL);
    expect(resolve).not.toHaveBeenCalled();
    expect((match.mock.calls[0] as unknown as [Request])[0].url).toBe(
      "https://s.example/en/products/a",
    );
  });

  it("renders normally on a miss", async () => {
    const { resolve, result } = run("https://s.example/en?gclid=1", {
      hit: false,
    });
    expect(await (await result).text()).toBe("rendered");
    expect(resolve).toHaveBeenCalled();
  });

  it.each([
    ["no tracking params", "https://s.example/en/products/a?variant=M", {}],
    ["signed-in visitor", "https://s.example/en?utm_source=x", { user: true }],
    [
      "personalising cookie",
      "https://s.example/en?utm_source=x",
      { cookie: "khaopad_cart=1" },
    ],
    ["API route", "https://s.example/api/shop/x?utm_source=x", {}],
    ["POST", "https://s.example/en?utm_source=x", { method: "POST" }],
  ])("skips the cache for %s", async (_label, href, opts) => {
    const { match, resolve, result } = run(href, opts);
    await result;
    expect(match).not.toHaveBeenCalled();
    expect(resolve).toHaveBeenCalled();
  });
});
