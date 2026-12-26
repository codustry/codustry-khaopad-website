import { describe, expect, it } from "vitest";
import {
  ARTICLE_CACHE,
  MEDIA_CACHE,
  NO_STORE,
  PAGE_CACHE,
  PRIVATE_NO_STORE,
  cacheControlFor,
  hasPersonalisingCookie,
  type CachePolicyInput,
} from "./cache-policy";

const base: CachePolicyInput = {
  path: "/en/blog",
  status: 200,
  cookieHeader: null,
  signedIn: false,
  setsCookie: false,
  existing: null,
};
const policy = (over: Partial<CachePolicyInput>) =>
  cacheControlFor({ ...base, ...over });

/**
 * The cacheability rule of @sveltejs/adapter-cloudflare's worker
 * (worktop `isCacheable`): status in this set and no private /
 * no-cache / no-store. Mirrored here so the test exercises the real
 * contract the policy has to satisfy.
 */
const ADAPTER_CACHEABLE = new Set([
  200, 203, 204, 300, 301, 404, 405, 410, 414, 501,
]);
function adapterWouldCache(status: number, cacheControl: string | null) {
  if (!cacheControl || status >= 400) return false;
  if (!ADAPTER_CACHEABLE.has(status)) return false;
  return !/(private|no-cache|no-store)/i.test(cacheControl);
}

describe("cacheControlFor", () => {
  it("keeps public caching for cookieless public pages", () => {
    expect(policy({})).toBe(PAGE_CACHE);
    expect(policy({ path: "/en/blog/hello" })).toBe(ARTICLE_CACHE);
  });

  it("sends private, no-store when the request carries a personalising cookie", () => {
    for (const cookie of [
      "khaopad_consent=%7B%7D",
      "khaopad_shop_cart=abcdefghijklmnop",
      "__Secure-khaopad_session=tok",
      "khaopad_session=tok",
      "khaopad_order_access=x",
      "_ga=1; better-auth.session_data=x",
    ]) {
      expect(policy({ cookieHeader: cookie }), cookie).toBe(PRIVATE_NO_STORE);
      expect(
        policy({ cookieHeader: cookie, path: "/en/blog/post" }),
        cookie,
      ).toBe(PRIVATE_NO_STORE);
    }
  });

  it("ignores unrelated cookies (third-party, locale)", () => {
    expect(policy({ cookieHeader: "_ga=GA1.2; __cf_bm=abc" })).toBe(PAGE_CACHE);
    expect(policy({ cookieHeader: "PARAGLIDE_LOCALE=th" })).toBe(PAGE_CACHE);
  });

  it("sends private, no-store for a signed-in user or a response that sets a cookie", () => {
    expect(policy({ signedIn: true })).toBe(PRIVATE_NO_STORE);
    expect(policy({ setsCookie: true })).toBe(PRIVATE_NO_STORE);
    // Even over a route's own public header.
    expect(policy({ setsCookie: true, existing: "public, max-age=60" })).toBe(
      PRIVATE_NO_STORE,
    );
  });

  it("never caches error responses, including media", () => {
    expect(policy({ status: 404 })).toBe(NO_STORE);
    expect(policy({ status: 500 })).toBe(NO_STORE);
    expect(policy({ path: "/api/media/x", status: 404 })).toBe(NO_STORE);
    expect(policy({ path: "/api/media/x", status: 500 })).toBe(NO_STORE);
    expect(
      policy({
        path: "/sitemap.xml",
        status: 500,
        existing: "public, max-age=300",
      }),
    ).toBe(NO_STORE);
  });

  it("gives media the long TTL only on success, with or without cookies", () => {
    expect(policy({ path: "/api/media/x" })).toBe(MEDIA_CACHE);
    expect(
      policy({ path: "/api/media/x", cookieHeader: "khaopad_consent=1" }),
    ).toBe(MEDIA_CACHE);
    expect(policy({ path: "/api/media/x", status: 302 })).toBe(NO_STORE);
  });

  it("keeps the existing admin, funnel and /api rules", () => {
    expect(policy({ path: "/admin/articles" })).toBe(NO_STORE);
    expect(policy({ path: "/en/cart" })).toBe(NO_STORE);
    expect(policy({ path: "/api/consent" })).toBe(NO_STORE);
    expect(policy({ path: "/api/auth/get-session" })).toBe(NO_STORE);
  });

  it("leaves a route's explicit header alone on success", () => {
    expect(
      policy({ path: "/sitemap.xml", existing: "public, max-age=300" }),
    ).toBeNull();
  });

  it("does not publicly cache the Accept-Language redirect at /", () => {
    expect(policy({ path: "/", status: 308 })).toBe(PRIVATE_NO_STORE);
  });
});

describe("hasPersonalisingCookie", () => {
  it("parses a Cookie header by name", () => {
    expect(hasPersonalisingCookie(null)).toBe(false);
    expect(hasPersonalisingCookie("")).toBe(false);
    expect(hasPersonalisingCookie("a=khaopad_consent")).toBe(false);
    expect(hasPersonalisingCookie("a=1;  khaopad_consent=x")).toBe(true);
  });
});

describe("edge cache never shares a personalised body", () => {
  /**
   * A miniature of the adapter: look up by URL first, otherwise render
   * and store when the policy allows. The renderer embeds the request's
   * consent cookie (the worst case: a page that personalises), so any
   * sharing between visitors shows up as a foreign value.
   */
  function edge() {
    const store = new Map<string, string>();
    return (url: string, cookie: string | null) => {
      const hit = store.get(url);
      if (hit !== undefined) return hit;
      const body = `consent=${cookie ?? "none"}`;
      const cc = cacheControlFor({
        ...base,
        path: new URL(url).pathname,
        cookieHeader: cookie,
      });
      if (adapterWouldCache(200, cc)) store.set(url, body);
      return body;
    };
  }

  it("two visitors with different cookies never see each other's page", () => {
    const fetchPage = edge();
    const url = "https://site.example/en/blog?probe=1";
    const a = fetchPage(url, "khaopad_consent=ALICE");
    const b = fetchPage(url, "khaopad_consent=BOB");
    const anon = fetchPage(url, null);
    expect(a).toBe("consent=khaopad_consent=ALICE");
    expect(b).toBe("consent=khaopad_consent=BOB");
    expect(anon).toBe("consent=none");
    // Only the cookieless render was stored, and every later visitor —
    // with or without cookies — gets that neutral copy, never another
    // visitor's state.
    expect(fetchPage(url, "khaopad_consent=CAROL")).toBe("consent=none");
  });

  it("cookieless pages are still stored and served from the edge", () => {
    const fetchPage = edge();
    const url = "https://site.example/en/blog/post";
    expect(fetchPage(url, null)).toBe("consent=none");
    expect(fetchPage(url, null)).toBe("consent=none");
  });
});
