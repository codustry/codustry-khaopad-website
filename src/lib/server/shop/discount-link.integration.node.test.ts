import { beforeEach, describe, expect, it } from "vitest";
import type { Cookies, RequestEvent } from "@sveltejs/kit";
import type Database from "better-sqlite3";
import { d1Shim, migratedDatabase } from "$lib/server/testing/sqlite-d1";
import {
  DISCOUNT_COOKIE,
  appliedDiscount,
  applyPendingDiscount,
  discountLinkHook,
  discountedSubtotal,
  normalizeDiscountCode,
  safeRedirectPath,
  winningAutomaticDiscount,
} from "./discount-link";
import { addRedeemCodes, createDiscount } from "$plugins/shop/discount-service";
import { SHOP_RATE_LIMITS, isRateLimited, rateLimitStore } from "./rate-limit";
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

  it("a personal code from a link stays the code the shopper was sent", async () => {
    // A unique-code promotion's own code is a SET- sentinel that can never
    // be redeemed; storing it lost the discount on the next load.
    const promo = await createDiscount(db, {
      codeSet: "unique",
      kind: "fixed_satang",
      valueSatang: 2000,
    });
    await addRedeemCodes(db, promo, [{ code: "VIP-ALICE", maxUses: 1 }]);
    const { cookies, jar } = fakeCookies({ [DISCOUNT_COOKIE]: "VIP-ALICE" });
    const cart = { id: "c1", discountCode: null as string | null };
    await applyPendingDiscount(db, cookies, cart, 20000, null);
    expect(cartCode()).toBe("VIP-ALICE");
    expect(cart.discountCode).toBe("VIP-ALICE");
    expect(jar.has(DISCOUNT_COOKIE)).toBe(false);
    // The summary shows the typed code, not the sentinel, and it still
    // validates on the next load.
    expect(await appliedDiscount(db, cart, 20000, null)).toEqual({
      code: "VIP-ALICE",
      ok: true,
      amountSatang: 2000,
      freeShipping: false,
    });
  });

  describe("the cookie shares the discount-failure rate limit", () => {
    const store = () =>
      rateLimitStore({ DB: db, BETTER_AUTH_SECRET: "test-secret-0123456789" });
    const throttle = () => ({ store: store(), ip: "203.0.113.7" });
    const tryCookie = async (code: string) => {
      const { cookies, jar } = fakeCookies({ [DISCOUNT_COOKIE]: code });
      const cart = { id: "c1", discountCode: null as string | null };
      await applyPendingDiscount(db, cookies, cart, 20000, null, throttle());
      return { cart, jar };
    };

    it("rejected cookie codes count, and past the limit no code is checked", async () => {
      for (let i = 0; i < SHOP_RATE_LIMITS.discountFailures.limit; i++) {
        await tryCookie(`GUESS${i}`);
      }
      expect(
        await isRateLimited(
          store(),
          SHOP_RATE_LIMITS.discountFailures,
          "203.0.113.7",
        ),
      ).toBe(true);
      // A correct guess now gets no answer: not applied, cookie kept.
      const { cart, jar } = await tryCookie("SALE10");
      expect(cart.discountCode).toBeNull();
      expect(cartCode()).toBeNull();
      expect(jar.get(DISCOUNT_COOKIE)).toBe("SALE10");
      // Another client is unaffected.
      const other = fakeCookies({ [DISCOUNT_COOKIE]: "SALE10" });
      await applyPendingDiscount(
        db,
        other.cookies,
        { id: "c1", discountCode: null },
        20000,
        null,
        { store: store(), ip: "198.51.100.1" },
      );
      expect(cartCode()).toBe("SALE10");
    });

    it("a code waiting for a bigger basket is not counted as a failure", async () => {
      for (let i = 0; i < SHOP_RATE_LIMITS.discountFailures.limit + 2; i++) {
        const { jar } = await tryCookie("BIG500");
        expect(jar.get(DISCOUNT_COOKIE)).toBe("BIG500");
      }
      expect(
        await isRateLimited(
          store(),
          SHOP_RATE_LIMITS.discountFailures,
          "203.0.113.7",
        ),
      ).toBe(false);
    });
  });

  describe("automatic discounts in the page total", () => {
    beforeEach(async () => {
      // 5% over THB 250, like a bulk-order promotion.
      await createDiscount(db, {
        method: "automatic",
        kind: "percent",
        valuePercent: 5,
        minOrderSatang: 25000,
      });
    });

    it("shows the automatic discount checkout/start will apply when there is no code", async () => {
      const auto = await winningAutomaticDiscount(db, null, 345000, null);
      expect(auto).toEqual({ amountSatang: 17250, freeShipping: false });
      expect(discountedSubtotal(345000, null, auto)).toBe(327750);
    });

    it("the better of code and automatic wins, ties to the code", async () => {
      // SALE10 is THB 10 off; 5% of THB 3,450 is THB 172.50.
      const code = await appliedDiscount(
        db,
        { id: "c1", discountCode: "SALE10" },
        345000,
        null,
      );
      const auto = await winningAutomaticDiscount(db, code, 345000, null);
      expect(auto).toEqual({ amountSatang: 17250, freeShipping: false });
      expect(discountedSubtotal(345000, code, auto)).toBe(327750);
      // At THB 200 the automatic's minimum is not met: the code applies.
      const small = await appliedDiscount(
        db,
        { id: "c1", discountCode: "SALE10" },
        20000,
        null,
      );
      expect(await winningAutomaticDiscount(db, small, 20000, null)).toBeNull();
      expect(discountedSubtotal(20000, small, null)).toBe(19000);
      const tie = {
        code: "X",
        ok: true as const,
        amountSatang: 1500,
        freeShipping: false,
      };
      expect(await winningAutomaticDiscount(db, tie, 30000, null)).toBeNull();
    });
  });
});
