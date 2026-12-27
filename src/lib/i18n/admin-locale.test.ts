import { describe, expect, it } from "vitest";
import {
  ADMIN_LOCALE_COOKIE,
  ADMIN_LOCALE_COOKIE_PATH,
  adminLocalesFrom,
  catalogCoverage,
  completeAdminLocales,
  extractMessageKeys,
  localeEndonym,
  matchAcceptLanguage,
  parseAcceptLanguage,
  readCookie,
  resolveAdminLocale,
} from "./admin-locale";

const AVAILABLE = ["en", "th"];

describe("admin locale precedence", () => {
  const all = {
    userLocale: "en",
    cookieLocale: "th",
    acceptLanguage: "en-US,en;q=0.9",
    adminDefaultLocale: "th",
    defaultLocale: "en",
    available: AVAILABLE,
  };

  it("1. the user's saved preference wins over everything", () => {
    expect(resolveAdminLocale(all)).toBe("en");
    expect(
      resolveAdminLocale({ ...all, userLocale: "th", cookieLocale: "en" }),
    ).toBe("th");
  });

  it("2. then the KP_ADMIN_LOCALE cookie", () => {
    expect(resolveAdminLocale({ ...all, userLocale: null })).toBe("th");
  });

  it("3. then Accept-Language", () => {
    expect(
      resolveAdminLocale({ ...all, userLocale: null, cookieLocale: null }),
    ).toBe("en");
    expect(
      resolveAdminLocale({
        available: AVAILABLE,
        acceptLanguage: "th-TH,th;q=0.9,en;q=0.8",
        defaultLocale: "en",
      }),
    ).toBe("th");
  });

  it("4. then ADMIN_DEFAULT_LOCALE, which defaults to th", () => {
    const base = { available: AVAILABLE, defaultLocale: "en" };
    expect(resolveAdminLocale({ ...base, adminDefaultLocale: "en" })).toBe(
      "en",
    );
    expect(resolveAdminLocale(base)).toBe("th");
    expect(resolveAdminLocale({ ...base, adminDefaultLocale: "" })).toBe("th");
  });

  it("5. then DEFAULT_LOCALE when ADMIN_DEFAULT_LOCALE is not an admin locale", () => {
    expect(
      resolveAdminLocale({
        available: ["en"],
        adminDefaultLocale: "th",
        defaultLocale: "en",
      }),
    ).toBe("en");
  });

  it("skips any step whose value is not an admin-complete locale", () => {
    // `zh` compiled for the storefront but not admin-complete.
    expect(
      resolveAdminLocale({
        userLocale: "zh",
        cookieLocale: "zh",
        acceptLanguage: "zh-CN,zh;q=0.9",
        available: AVAILABLE,
      }),
    ).toBe("th");
    expect(
      resolveAdminLocale({ cookieLocale: "../x", available: AVAILABLE }),
    ).toBe("th");
  });
});

/**
 * A tiny browser cookie jar with RFC 6265 path matching: enough to replay
 * "choose ไทย in the admin, open /en/, come back to /admin".
 */
class CookieJar {
  private cookies = new Map<string, { value: string; path: string }>();
  set(name: string, value: string, path: string) {
    this.cookies.set(`${name}@${path}`, { value, path });
  }
  header(requestPath: string): string {
    const matches = (cookiePath: string) =>
      cookiePath === "/" ||
      requestPath === cookiePath ||
      requestPath.startsWith(`${cookiePath}/`);
    return [...this.cookies.entries()]
      .filter(([, c]) => matches(c.path))
      .map(([key, c]) => `${key.split("@")[0]}=${c.value}`)
      .join("; ");
  }
}

describe("visiting the storefront does not change the admin", () => {
  const adminLocaleFor = (jar: CookieJar, path: string, accept?: string) =>
    resolveAdminLocale({
      cookieLocale: readCookie(jar.header(path), ADMIN_LOCALE_COOKIE),
      acceptLanguage: accept,
      adminDefaultLocale: undefined,
      defaultLocale: "en",
      available: AVAILABLE,
    });

  it("choose ไทย, open /en/, back to /admin: still Thai", () => {
    const jar = new CookieJar();
    // The admin toggle writes the admin cookie, scoped to /admin.
    jar.set(ADMIN_LOCALE_COOKIE, "th", ADMIN_LOCALE_COOKIE_PATH);
    expect(adminLocaleFor(jar, "/admin")).toBe("th");
    // The storefront's Paraglide runtime writes its own cookie on /en/.
    jar.set("PARAGLIDE_LOCALE", "en", "/");
    expect(jar.header("/en/")).not.toContain(ADMIN_LOCALE_COOKIE);
    expect(adminLocaleFor(jar, "/admin")).toBe("th");
    expect(adminLocaleFor(jar, "/admin/shop/orders", "en-US")).toBe("th");
  });

  it("a storefront cookie alone does not pick the admin language", () => {
    const jar = new CookieJar();
    jar.set("PARAGLIDE_LOCALE", "en", "/");
    expect(adminLocaleFor(jar, "/admin", "th-TH,th;q=0.9")).toBe("th");
    expect(adminLocaleFor(jar, "/admin")).toBe("th"); // ADMIN_DEFAULT_LOCALE
  });
});

describe("Accept-Language", () => {
  it("orders by q, then position, and drops * and q=0", () => {
    expect(parseAcceptLanguage("en;q=0.5, th-TH, *, fr;q=0")).toEqual([
      "th-th",
      "en",
    ]);
    expect(parseAcceptLanguage(null)).toEqual([]);
  });

  it("th-TH gives th", () => {
    expect(matchAcceptLanguage("th-TH", AVAILABLE)).toBe("th");
    expect(matchAcceptLanguage("en-GB,en;q=0.9", AVAILABLE)).toBe("en");
    expect(matchAcceptLanguage("ja,zh;q=0.8", AVAILABLE)).toBeNull();
  });
});

describe("admin-complete locales", () => {
  const keys = Array.from({ length: 100 }, (_, i) => `k${i}`);
  const full = Object.fromEntries(keys.map((k) => [k, `v ${k}`]));
  const partial = (n: number) =>
    Object.fromEntries(keys.slice(0, n).map((k) => [k, `x ${k}`]));

  it("hides an incomplete locale and keeps one at the threshold", () => {
    const catalogs = {
      en: full,
      th: partial(100),
      zh: partial(32),
      ja: partial(98),
      ko: partial(97),
    };
    expect(completeAdminLocales(keys, catalogs, "en")).toEqual([
      "en",
      "th",
      "ja",
    ]);
  });

  it("counts empty strings as untranslated and ignores keys the base lacks", () => {
    const th = { ...full, k0: "  " };
    expect(catalogCoverage(keys, th, full)).toBeCloseTo(0.99);
    expect(catalogCoverage([...keys, "not_a_message"], full, full)).toBe(1);
  });

  it("intersects with the compiled locales", () => {
    expect(adminLocalesFrom(["en", "th", "zh"], ["en", "th"])).toEqual([
      "en",
      "th",
    ]);
    // Outside a Vite build (no define) every compiled locale is kept.
    expect(adminLocalesFrom(["en", "th"], null)).toEqual(["en", "th"]);
  });

  it("extracts m.key( and m['key'] calls", () => {
    const keysFound = extractMessageKeys(
      "{m.cms_save()} {m.admin_locale_menu({ language })} m['cms_x'] item.m.no form.m",
    );
    expect([...keysFound].sort()).toEqual([
      "admin_locale_menu",
      "cms_save",
      "cms_x",
    ]);
  });
});

describe("helpers", () => {
  it("names locales in their own language", () => {
    expect(localeEndonym("th")).toBe("ไทย");
    expect(localeEndonym("en")).toBe("English");
    expect(localeEndonym("zh")).toBe("中文");
    expect(localeEndonym("xx")).toBe("XX");
  });

  it("reads one cookie", () => {
    expect(readCookie("a=1; KP_ADMIN_LOCALE=th; b=2", "KP_ADMIN_LOCALE")).toBe(
      "th",
    );
    expect(readCookie("PARAGLIDE_LOCALE=en", "KP_ADMIN_LOCALE")).toBeNull();
  });
});
