import type { Cookies } from "@sveltejs/kit";
import { describe, expect, it } from "vitest";
import {
  ATTRIBUTION_COOKIE,
  marketingChannel,
  mergeTouch,
  parseAttribution,
  recordTouch,
  touchFromRequest,
  type AttributionTouch,
} from "./attribution";

const SELF = "shop.example";
const NOW = new Date("2026-12-20T08:00:00Z");
const ALL = { analytics: true, marketing: true };
const ANALYTICS_ONLY = { analytics: true, marketing: false };
const NONE = { analytics: false, marketing: false };

function touch(url: string, referrer: string | null, consent = ALL) {
  const u = new URL(url, `https://${SELF}`);
  return touchFromRequest({
    path: u.pathname,
    params: u.searchParams,
    referrer,
    selfHost: SELF,
    consent,
    now: NOW,
  });
}

/** In-memory Cookies with a log of writes. */
function fakeCookies(initial: Record<string, string> = {}) {
  const jar = new Map(Object.entries(initial));
  const log: string[] = [];
  const cookies = {
    get: (name: string) => jar.get(name),
    getAll: () => [...jar].map(([name, value]) => ({ name, value })),
    set: (name: string, value: string) => {
      jar.set(name, value);
      log.push(`set ${name}`);
    },
    delete: (name: string) => {
      jar.delete(name);
      log.push(`delete ${name}`);
    },
    serialize: () => "",
  } as unknown as Cookies;
  return { cookies, jar, log };
}

describe("touchFromRequest", () => {
  it("records nothing without analytics consent", () => {
    expect(touch("/th?utm_source=line", "https://line.me/", NONE)).toBeNull();
  });

  it("skips internal navigation, keeps tagged internal links", () => {
    expect(touch("/th/products/a", `https://${SELF}/th`)).toBeNull();
    expect(
      touch(
        "/th/products/a?utm_source=banner&utm_medium=internal_promo",
        `https://${SELF}/th`,
      ),
    ).toMatchObject({ source: "banner", medium: "internal_promo" });
  });

  it("reduces the referrer to a host and keeps the landing path without query", () => {
    const t = touch(
      "/th/collections/gifts?utm_source=Newsletter&utm_medium=email&utm_campaign=XMAS-2026&utm_content=Hero&utm_term=Gift+Box",
      "https://mail.example.org/inbox?id=secret",
    );
    expect(t).toEqual<AttributionTouch>({
      channel: "email",
      source: "newsletter",
      medium: "email",
      campaign: "xmas-2026",
      content: "hero",
      term: "other",
      referrer_host: "mail.example.org",
      landing_path: "/th/collections/gifts",
      click_id_type: null,
      click_id: null,
      at: "2026-12-20",
    });
  });

  it("keeps click id values only with marketing consent", () => {
    const url = "/th?gclid=Cj0KCQiA_abc-123";
    expect(touch(url, null, ALL)).toMatchObject({
      channel: "paid_search",
      click_id_type: "gclid",
      click_id: "Cj0KCQiA_abc-123",
    });
    expect(touch(url, null, ANALYTICS_ONLY)).toMatchObject({
      channel: "paid_search",
      click_id_type: "gclid",
      click_id: null,
    });
  });

  it("drops a malformed click id value but keeps its type", () => {
    expect(touch("/th?ttclid=<script>", null)).toMatchObject({
      channel: "paid_social",
      click_id_type: "ttclid",
      click_id: null,
    });
  });

  it("classifies organic search, social and direct", () => {
    expect(touch("/th", "https://www.google.co.th/search?q=x")).toMatchObject({
      channel: "organic_search",
      source: "google",
      referrer_host: "google.co.th",
    });
    expect(touch("/th", "https://l.facebook.com/")).toMatchObject({
      channel: "social",
      source: "facebook",
    });
    expect(touch("/th", null)).toMatchObject({
      channel: "direct",
      source: "direct",
    });
  });
});

describe("marketingChannel", () => {
  const base = { channel: "referral", source: "x", medium: "referral" };
  it("maps paid mediums by source kind", () => {
    expect(
      marketingChannel({ ...base, source: "facebook", medium: "cpc" }, null),
    ).toBe("paid_social");
    expect(
      marketingChannel({ ...base, source: "google", medium: "cpc" }, null),
    ).toBe("paid_search");
    expect(marketingChannel({ ...base, medium: "kol" }, null)).toBe(
      "affiliate",
    );
    expect(
      marketingChannel(
        { ...base, source: "facebook", medium: "social" },
        "fbclid",
      ),
    ).toBe("social");
    expect(
      marketingChannel(
        { ...base, channel: "internal", medium: "internal" },
        null,
      ),
    ).toBe("referral");
  });
});

describe("mergeTouch", () => {
  const ad = touch("/th?utm_source=facebook&utm_medium=paid_social", null)!;
  const mail = touch("/th?utm_source=newsletter&utm_medium=email", null)!;
  const direct = touch("/th", null)!;

  it("sets first and last on the first touch, even a direct one", () => {
    expect(mergeTouch(null, direct)).toEqual({
      first_touch: direct,
      last_touch: direct,
    });
  });

  it("moves last on non-direct touches and keeps first", () => {
    const one = mergeTouch(null, ad)!;
    expect(mergeTouch(one, mail)).toEqual({
      first_touch: ad,
      last_touch: mail,
    });
  });

  it("ignores a later direct visit and a repeat of the same touch", () => {
    const one = mergeTouch(null, ad)!;
    expect(mergeTouch(one, direct)).toBeNull();
    expect(mergeTouch(one, { ...ad, at: "2026-12-21" })).toBeNull();
  });
});

describe("parseAttribution", () => {
  const good = JSON.stringify({
    first_touch: touch("/th?fbclid=abc", null),
    last_touch: null,
  });

  it("returns nothing without analytics consent", () => {
    expect(parseAttribution(good, NONE)).toBeNull();
  });

  it("drops a stored click id when marketing consent is gone", () => {
    expect(parseAttribution(good, ANALYTICS_ONLY)?.first_touch).toMatchObject({
      click_id_type: "fbclid",
      click_id: null,
    });
    expect(parseAttribution(good, ALL)?.first_touch?.click_id).toBe("abc");
  });

  it("re-validates a tampered cookie", () => {
    const forged = JSON.stringify({
      first_touch: {
        channel: "paid_search",
        source: "<b>Evil</b>",
        medium: "cpc",
        campaign: "x".repeat(500),
        content: "none",
        term: "none",
        referrer_host: "evil.example",
        landing_path: "https://evil.example/",
        click_id_type: "sessionid",
        click_id: "abc",
        at: "2026-12-20",
      },
    });
    expect(parseAttribution(forged, ALL)?.first_touch).toMatchObject({
      source: "other",
      campaign: "other",
      landing_path: "/",
      click_id_type: null,
      click_id: null,
    });
    expect(
      parseAttribution(JSON.stringify({ first_touch: { channel: "tv" } }), ALL),
    ).toBeNull();
    expect(parseAttribution("not json", ALL)).toBeNull();
  });
});

describe("recordTouch", () => {
  const url = new URL(`https://${SELF}/th?utm_source=line&utm_medium=social`);

  it("writes the cookie on a new touch and not again for the same one", () => {
    const { cookies, jar, log } = fakeCookies();
    recordTouch(cookies, url, { referrer: null, consent: ALL, now: NOW });
    expect(JSON.parse(jar.get(ATTRIBUTION_COOKIE)!).first_touch.source).toBe(
      "line",
    );
    recordTouch(cookies, url, { referrer: null, consent: ALL, now: NOW });
    expect(log).toEqual([`set ${ATTRIBUTION_COOKIE}`]);
  });

  it("deletes the cookie when analytics consent is withdrawn", () => {
    const { cookies, jar } = fakeCookies({ [ATTRIBUTION_COOKIE]: "{}" });
    expect(
      recordTouch(cookies, url, { referrer: null, consent: NONE }),
    ).toBeNull();
    expect(jar.has(ATTRIBUTION_COOKIE)).toBe(false);
  });

  it("rewrites the cookie without the click id once marketing consent is withdrawn", () => {
    const { cookies, jar } = fakeCookies();
    const ad = new URL(`https://${SELF}/th?gclid=abc`);
    recordTouch(cookies, ad, { referrer: null, consent: ALL, now: NOW });
    expect(jar.get(ATTRIBUTION_COOKIE)).toContain('"click_id":"abc"');
    const internal = new URL(`https://${SELF}/th/cart`);
    recordTouch(cookies, internal, {
      referrer: `https://${SELF}/th`,
      consent: ANALYTICS_ONLY,
    });
    expect(jar.get(ATTRIBUTION_COOKIE)).not.toContain("abc");
    expect(jar.get(ATTRIBUTION_COOKIE)).toContain('"click_id_type":"gclid"');
  });
});
