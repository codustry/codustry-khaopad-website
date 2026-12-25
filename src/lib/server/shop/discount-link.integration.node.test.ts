import { beforeEach, describe, expect, it } from "vitest";
import type { Cookies, RequestEvent } from "@sveltejs/kit";
import type Database from "better-sqlite3";
import { d1Shim, migratedDatabase } from "$lib/server/testing/sqlite-d1";
import {
  DISCOUNT_COOKIE,
  appliedDiscount,
  applyPendingDiscount,
  discountLinkHook,
  normalizeDiscountCode,
  safeRedirectPath,
} from "./discount-link";
import { GET as discountRouteGET } from "../../../routes/(www)/discount/[code]/+server";

/** In-memory Cookies with SvelteKit's serialize shape. */
function fakeCookies(initial: Record<string, string> = {}) {
  const jar = new Map(Object.entries(initial));
  const cookies = {
    get: (n: string) => jar.get(n),
    set: (n: string, v: string) => void jar.set(n, v),
    delete: (n: string) => void jar.delete(n),
    serialize: (n: string, v: string, o: { maxAge?: number }) =>
      `${n}=${v}; Path=/; Max-Age=${o.maxAge}; HttpOnly; SameSite=Lax`,
  } as unknown as Cookies;
  return { cookies, jar };
}

describe("normalizeDiscountCode / safeRedirectPath", () => {
  it("accepts plausible codes and rejects junk", () => {
    expect(normalizeDiscountCode("  SONGKRAN10 ")).toBe("SONGKRAN10");
    expect(normalizeDiscountCode("a-b_c")).toBe("a-b_c");
    expect(normalizeDiscountCode("")).toBeNull();
    expect(normalizeDiscountCode("<script>")).toBeNull();
    expect(normalizeDiscountCode("x".repeat(65))).toBeNull();
  });

  it("only allows same-site relative redirects", () => {
    expect(safeRedirectPath("/th/products/kit", "/en/")).toBe(
      "/th/products/kit",
    );
    expect(safeRedirectPath("//evil.test/x", "/en/")).toBe("/en/");
    expect(safeRedirectPath("/\\evil.test", "/en/")).toBe("/en/");
    expect(safeRedirectPath("https://evil.test", "/en/")).toBe("/en/");
    expect(safeRedirectPath(null, "/en/")).toBe("/en/");
  });
});

describe("?discount= link hook", () => {
  const run = async (
    href: string,
    surface: "www" | "admin" = "www",
    method = "GET",
  ) => {
    const { cookies } = fakeCookies();
    const event = {
      url: new URL(href),
      request: new Request(href, { method }),
      locals: { surface },
      cookies,
    } as unknown as RequestEvent;
    let resolved = false;
    const res = await discountLinkHook({
      event,
      resolve: async () => {
        resolved = true;
        return new Response("page");
      },
    });
    return { res, resolved };
  };

  it("stores the code and redirects to the clean URL", async () => {
    const { res, resolved } = await run(
      "https://shop.test/th/products/kit?discount=SALE10&utm_source=line",
    );
    expect(resolved).toBe(false);
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(
      "/th/products/kit?utm_source=line",
    );
    expect(res.headers.get("set-cookie")).toContain(
      `${DISCOUNT_COOKIE}=SALE10`,
    );
    expect(res.headers.get("cache-control")).toBe("private, no-store");
  });

  it("strips an invalid code without setting a cookie", async () => {
    const { res } = await run("https://shop.test/th?discount=%3Cx%3E");
    expect(res.headers.get("location")).toBe("/th");
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  it("leaves admin, API and non-GET requests alone", async () => {
    expect(
      (await run("https://shop.test/admin?discount=A", "admin")).resolved,
    ).toBe(true);
    expect((await run("https://shop.test/api/x?discount=A")).resolved).toBe(
      true,
    );
    expect(
      (await run("https://shop.test/th?discount=A", "www", "POST")).resolved,
    ).toBe(true);
    expect((await run("https://shop.test/th?other=1")).resolved).toBe(true);
  });

  it("/discount/CODE remembers the code and follows a safe redirect", async () => {
    const { cookies } = fakeCookies();
    const res = (await discountRouteGET({
      cookies,
      url: new URL(
        "https://shop.test/discount/SALE10?redirect=/th/products/kit",
      ),
      params: { code: "SALE10" },
    } as never)) as Response;
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/th/products/kit");
    expect(res.headers.get("set-cookie")).toContain(
      `${DISCOUNT_COOKIE}=SALE10`,
    );

    const evil = (await discountRouteGET({
      cookies,
      url: new URL("https://shop.test/discount/SALE10?redirect=//evil.test"),
      params: { code: "SALE10" },
    } as never)) as Response;
    expect(evil.headers.get("location")).toBe("/en/");
  });
});

describe("applying a pending code to the cart", () => {
  let sqlite: Database.Database;
  let db: D1Database;
  const now = "2026-01-01T00:00:00.000Z";

  beforeEach(() => {
    sqlite = migratedDatabase();
    db = d1Shim(sqlite);
    sqlite
      .prepare(
        `INSERT INTO shop_discount_codes (id, code, method, kind, value_satang, min_order_satang, active, created_at, updated_at)
         VALUES (?, ?, 'code', 'fixed_satang', ?, ?, 1, ?, ?)`,
      )
      .run("d1", "SALE10", 1000, null, now, now);
    sqlite
      .prepare(
        `INSERT INTO shop_discount_codes (id, code, method, kind, value_satang, min_order_satang, active, created_at, updated_at)
         VALUES (?, ?, 'code', 'fixed_satang', ?, ?, 1, ?, ?)`,
      )
      .run("d2", "BIG500", 5000, 50000, now, now);
    sqlite
      .prepare(
        `INSERT INTO shop_carts (id, session_id, status, created_at, updated_at) VALUES ('c1', 's1', 'open', ?, ?)`,
      )
      .run(now, now);
  });

  const cartCode = () =>
    (
      sqlite
        .prepare("SELECT discount_code FROM shop_carts WHERE id='c1'")
        .get() as {
        discount_code: string | null;
      }
    ).discount_code;

  it("moves a valid cookie code onto the cart and clears the cookie", async () => {
    const { cookies, jar } = fakeCookies({ [DISCOUNT_COOKIE]: "SALE10" });
    const cart = { id: "c1", discountCode: null as string | null };
    await applyPendingDiscount(db, cookies, cart, 20000, null);
    expect(cartCode()).toBe("SALE10");
    expect(cart.discountCode).toBe("SALE10");
    expect(jar.has(DISCOUNT_COOKIE)).toBe(false);
    expect(await appliedDiscount(db, cart, 20000, null)).toEqual({
      code: "SALE10",
      ok: true,
      amountSatang: 1000,
      freeShipping: false,
    });
  });

  it("keeps a code waiting while the basket is under the minimum", async () => {
    const { cookies, jar } = fakeCookies({ [DISCOUNT_COOKIE]: "BIG500" });
    await applyPendingDiscount(
      db,
      cookies,
      { id: "c1", discountCode: null },
      20000,
      null,
    );
    expect(cartCode()).toBeNull();
    expect(jar.get(DISCOUNT_COOKIE)).toBe("BIG500");
  });

  it("drops an unknown code", async () => {
    const { cookies, jar } = fakeCookies({ [DISCOUNT_COOKIE]: "NOPE" });
    await applyPendingDiscount(
      db,
      cookies,
      { id: "c1", discountCode: null },
      20000,
      null,
    );
    expect(cartCode()).toBeNull();
    expect(jar.has(DISCOUNT_COOKIE)).toBe(false);
  });

  it("never replaces a code the shopper already applied", async () => {
    sqlite
      .prepare("UPDATE shop_carts SET discount_code='BIG500' WHERE id='c1'")
      .run();
    const { cookies } = fakeCookies({ [DISCOUNT_COOKIE]: "SALE10" });
    await applyPendingDiscount(
      db,
      cookies,
      { id: "c1", discountCode: "BIG500" },
      20000,
      null,
    );
    expect(cartCode()).toBe("BIG500");
  });

  it("reports a stored code that no longer qualifies, and ignores attribution stashes", async () => {
    expect(
      await appliedDiscount(
        db,
        { id: "c1", discountCode: "BIG500" },
        20000,
        null,
      ),
    ).toEqual({
      code: "BIG500",
      ok: false,
      reason: "SUBTOTAL_TOO_LOW",
    });
    expect(
      await appliedDiscount(
        db,
        { id: "c1", discountCode: "attribution:a1" },
        20000,
        null,
      ),
    ).toBeNull();
  });
});
