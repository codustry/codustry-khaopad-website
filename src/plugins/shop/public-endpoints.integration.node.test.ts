/**
 * Public shop endpoints: the durable rate limiter, the email-proof
 * throttle on order access, back-in-stock double opt-in + unsubscribe,
 * and the abandoned-checkout recovery flow (selection, signed single-use
 * restore token).
 *
 * Runs against the REAL migrations (0039 included) on better-sqlite3
 * through the same D1 shim as the other shop integration tests.
 */
import Database from "better-sqlite3";
import { readFileSync, readdirSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Cookies } from "@sveltejs/kit";
import {
  SHOP_RATE_LIMITS,
  hitRateLimit,
  isRateLimited,
  pruneRateLimits,
  rateLimitKey,
  shopRateLimitsEnabled,
  type RateLimitD1,
  type RateLimitStore,
} from "$lib/server/shop/rate-limit";
import { hashIp } from "$lib/server/forms";
import { canViewOrder, grantOrderAccess } from "$lib/server/shop/order-access";
import {
  BIS_UNCONFIRMED_TTL_MS,
  backInStockDoubleOptIn,
  confirmBackInStock,
  notifyBackInStock,
  pruneUnconfirmedBackInStock,
  sendBackInStockConfirmation,
  subscribeBackInStock,
  unsubscribeBackInStock,
} from "./back-in-stock";
import {
  RESTORE_TOKEN_TTL_MS,
  abandonedCartEmailsEnabled,
  sendAbandonedCartEmail,
  signRestoreToken,
  verifyRestoreToken,
} from "./abandoned-cart-email";
import { CartService } from "./cart-service";
import {
  actions as cartActions,
  load as cartLoad,
} from "../../routes/(www)/[locale]/cart/+page.server";

vi.mock("$app/environment", () => ({ dev: false }));

const MIGRATIONS_DIR = new URL("../../../drizzle", import.meta.url).pathname;
const SECRET = "test-secret-at-least-32-characters-long";

function applyMigrations(db: Database.Database) {
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith(".sql"))
    .sort();
  for (const file of files) {
    const sql = readFileSync(`${MIGRATIONS_DIR}/${file}`, "utf8");
    for (const stmt of sql.split("--> statement-breakpoint")) {
      if (stmt.trim()) db.exec(stmt);
    }
  }
}

function d1Shim(db: Database.Database): D1Database {
  const run = (sql: string, params: unknown[]) => {
    const numbered = [...sql.matchAll(/\?(\d+)/g)].map((m) => Number(m[1]));
    const bound =
      numbered.length > 0 ? numbered.map((n) => params[n - 1]) : params;
    const stmt = db.prepare(sql.replace(/\?\d+/g, "?"));
    if (/^\s*(select|pragma)/i.test(sql) || /returning/i.test(sql)) {
      const results = stmt.all(...bound);
      return { results, success: true, meta: {} };
    }
    const info = stmt.run(...bound);
    return { results: [], success: true, meta: { changes: info.changes } };
  };
  const makeStmt = (sql: string, params: unknown[] = []): D1PreparedStatement =>
    ({
      bind: (...p: unknown[]) => makeStmt(sql, p),
      all: async () => run(sql, params),
      run: async () => run(sql, params),
      first: async (col?: string) => {
        const r = run(sql, params).results as Record<string, unknown>[];
        const row = r[0] ?? null;
        return col && row ? row[col] : row;
      },
      raw: async () =>
        (run(sql, params).results as Record<string, unknown>[]).map((r) =>
          Object.values(r),
        ),
    }) as unknown as D1PreparedStatement;
  return {
    prepare: (sql: string) => makeStmt(sql),
    batch: async (stmts: D1PreparedStatement[]) =>
      Promise.all(stmts.map((s) => s.run())),
    exec: async (sql: string) => {
      db.exec(sql);
      return { count: 0, duration: 0 };
    },
    dump: async () => new ArrayBuffer(0),
  } as unknown as D1Database;
}

function jar(initial: Record<string, string> = {}): Cookies {
  const store = new Map(Object.entries(initial));
  return {
    get: (name: string) => store.get(name),
    getAll: () => [...store].map(([name, value]) => ({ name, value })),
    set: (name: string, value: string) => void store.set(name, value),
    delete: (name: string) => void store.delete(name),
    serialize: () => "",
  } as unknown as Cookies;
}

const NOW = "2026-08-12T10:00:00.000Z";

function seedVariant(db: Database.Database, variantId: string) {
  db.prepare(
    `INSERT OR IGNORE INTO shop_products (id, slug, status, created_at, updated_at)
     VALUES ('prod-1', 'classic-tee', 'active', ?, ?)`,
  ).run(NOW, NOW);
  db.prepare(
    `INSERT OR IGNORE INTO shop_product_localizations (product_id, locale, title)
     VALUES ('prod-1', 'en', 'Classic Tee'), ('prod-1', 'th', 'เสื้อยืดคลาสสิก')`,
  ).run();
  db.prepare(
    `INSERT INTO shop_product_variants (id, product_id, status, title_cached, price_satang, position)
     VALUES (?, 'prod-1', 'active', 'Default', 19900, 1)`,
  ).run(variantId);
}

let sqlite: Database.Database;
let d1: D1Database;

beforeEach(() => {
  sqlite = new Database(":memory:");
  applyMigrations(sqlite);
  d1 = d1Shim(sqlite);
});

afterEach(() => {
  sqlite.close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const rule = { bucket: "test", limit: 3, windowMs: 60_000 };
const store = (): RateLimitStore => ({
  db: d1 as unknown as RateLimitD1,
  secret: SECRET,
});

describe("shop rate limiter (D1)", () => {
  it("allows `limit` hits per window, then refuses until it passes", async () => {
    const t = 1_000_000;
    const db = store();
    expect(await hitRateLimit(db, rule, "1.2.3.4", t)).toBe(true);
    expect(await hitRateLimit(db, rule, "1.2.3.4", t + 1)).toBe(true);
    expect(await hitRateLimit(db, rule, "1.2.3.4", t + 2)).toBe(true);
    expect(await hitRateLimit(db, rule, "1.2.3.4", t + 3)).toBe(false);
    expect(await isRateLimited(db, rule, "1.2.3.4", t + 4)).toBe(true);
    // Another client is unaffected.
    expect(await hitRateLimit(db, rule, "5.6.7.8", t + 5)).toBe(true);
    // A fresh window starts the count again.
    expect(await hitRateLimit(db, rule, "1.2.3.4", t + 60_001)).toBe(true);
    expect(await isRateLimited(db, rule, "1.2.3.4", t + 60_002)).toBe(false);
  });

  it("concurrent hits never exceed the limit", async () => {
    const db = store();
    const results = await Promise.all(
      Array.from({ length: 10 }, () => hitRateLimit(db, rule, "9.9.9.9", 5)),
    );
    expect(results.filter(Boolean)).toHaveLength(3);
  });

  it("stores only keyed hashes", async () => {
    await hitRateLimit(store(), rule, "Buyer@Example.com", 1);
    const keys = sqlite
      .prepare(`SELECT key FROM shop_rate_limits`)
      .all()
      .map((r) => (r as { key: string }).key);
    expect(keys).toEqual([
      await rateLimitKey("test", "buyer@example.com", SECRET),
    ]);
    expect(keys[0]).toMatch(/^test:[0-9a-f]{16}$/);
    expect(keys[0]).not.toContain("example");
  });

  it("keys the hash with the app secret (same scheme as hashIp)", async () => {
    const keyed = await rateLimitKey("test", "1.2.3.4", SECRET);
    // An unkeyed digest — what a brute-forcer can precompute for every
    // IPv4 address — does not match a stored key.
    expect(keyed).not.toBe(await rateLimitKey("test", "1.2.3.4"));
    expect(keyed).toBe(`test:${await hashIp("test:1.2.3.4", SECRET)}`);
    // Another secret (another install) gives unrelated keys.
    expect(keyed).not.toBe(await rateLimitKey("test", "1.2.3.4", "other"));
    // Counters written under one secret are not read under another: the
    // limit is per install, and rotating the secret resets the windows.
    for (let i = 0; i < 3; i++)
      await hitRateLimit(store(), rule, "1.2.3.4", 10);
    expect(await isRateLimited(store(), rule, "1.2.3.4", 11)).toBe(true);
    expect(
      await isRateLimited(
        { db: store().db, secret: "rotated" },
        rule,
        "1.2.3.4",
        11,
      ),
    ).toBe(false);
  });

  it("still limits without a secret (unkeyed fallback)", async () => {
    const bare = { db: store().db };
    for (let i = 0; i < 3; i++) await hitRateLimit(bare, rule, "1.2.3.4", 10);
    expect(await hitRateLimit(bare, rule, "1.2.3.4", 11)).toBe(false);
  });

  it("fails open when the database errors", async () => {
    const broken = {
      prepare() {
        throw new Error("D1 down");
      },
    } as unknown as RateLimitD1;
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const db = { db: broken, secret: SECRET };
    expect(await hitRateLimit(db, rule, "x")).toBe(true);
    expect(await isRateLimited(db, rule, "x")).toBe(false);
  });

  it("prunes old windows", async () => {
    await hitRateLimit(store(), rule, "old", 0);
    await hitRateLimit(store(), rule, "new", 100 * 60 * 60 * 1000);
    expect(await pruneRateLimits(store().db, 100 * 60 * 60 * 1000)).toBe(1);
  });

  it("SHOP_RATE_LIMITS=off disables it", () => {
    expect(shopRateLimitsEnabled({})).toBe(true);
    expect(shopRateLimitsEnabled({ SHOP_RATE_LIMITS: "off" })).toBe(false);
  });
});

describe("order access — email proof throttle", () => {
  const order = {
    orderNumber: "KP-2026-00001",
    email: "buyer@example.com",
    userId: null,
  };

  it("after too many wrong emails, even the right one is refused", async () => {
    const throttle = { store: store(), ip: "1.2.3.4" };
    const view = (email: string, cookies = jar()) =>
      canViewOrder({
        order,
        user: null,
        email,
        cookies,
        secret: SECRET,
        throttle,
      });
    expect(await view("buyer@example.com")).toBe(true);
    for (let i = 0; i < SHOP_RATE_LIMITS.orderEmailFailures.limit; i++) {
      expect(await view(`guess${i}@example.com`)).toBe(false);
    }
    expect(await view("buyer@example.com")).toBe(false);

    // The browser that placed the order is not affected.
    const cookies = jar();
    await grantOrderAccess(cookies, SECRET, order.orderNumber);
    expect(await view("", cookies)).toBe(true);

    // Another client IP is not affected.
    expect(
      await canViewOrder({
        order,
        user: null,
        email: "buyer@example.com",
        cookies: jar(),
        secret: SECRET,
        throttle: { ...throttle, ip: "5.6.7.8" },
      }),
    ).toBe(true);
  });

  it("an absent email is not counted as a failure", async () => {
    const throttle = { store: store(), ip: "1.2.3.4" };
    for (let i = 0; i < 20; i++) {
      await canViewOrder({
        order,
        user: null,
        email: null,
        cookies: jar(),
        secret: SECRET,
        throttle,
      });
    }
    expect(
      await canViewOrder({
        order,
        user: null,
        email: "buyer@example.com",
        cookies: jar(),
        secret: SECRET,
        throttle,
      }),
    ).toBe(true);
  });
});

describe("back-in-stock double opt-in", () => {
  const env = {
    RESEND_API_KEY: "re_test",
    RESEND_FROM: "shop@example.com",
    PUBLIC_SITE_URL: "https://shop.example.com",
  };

  beforeEach(() => seedVariant(sqlite, "var-1"));

  function mailMock() {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }
  const bodies = (fetchMock: ReturnType<typeof vi.fn>) =>
    fetchMock.mock.calls.map(
      (c) =>
        JSON.parse((c[1] as RequestInit).body as string) as {
          to: string[];
          subject: string;
          html: string;
          headers?: Record<string, string>;
        },
    );

  it("is on by default; SHOP_BIS_DOUBLE_OPT_IN=off turns it off", () => {
    expect(backInStockDoubleOptIn({})).toBe(true);
    expect(backInStockDoubleOptIn({ SHOP_BIS_DOUBLE_OPT_IN: "off" })).toBe(
      false,
    );
  });

  it("an unconfirmed signup gets no restock mail", async () => {
    const sub = await subscribeBackInStock(d1, {
      variantId: "var-1",
      email: "victim@example.com",
    });
    expect(sub).toMatchObject({ ok: true, confirmed: false });
    const fetchMock = mailMock();
    expect(await notifyBackInStock(env, d1, "var-1")).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("the confirmation mail links to confirm; confirming enables restock mail with an unsubscribe link", async () => {
    const sub = await subscribeBackInStock(d1, {
      variantId: "var-1",
      email: "fan@example.com",
      locale: "th",
    });
    if (!sub.ok) throw new Error("subscribe failed");
    const fetchMock = mailMock();
    expect(
      await sendBackInStockConfirmation(env, d1, {
        variantId: "var-1",
        email: "fan@example.com",
        locale: "th",
        token: sub.token,
      }),
    ).toBe(true);
    const [confirmMail] = bodies(fetchMock);
    expect(confirmMail.to).toEqual(["fan@example.com"]);
    expect(confirmMail.html).toContain(
      `https://shop.example.com/api/shop/back-in-stock/confirm?token=${sub.token}`,
    );

    expect(await confirmBackInStock(d1, sub.token)).toEqual({
      locale: "th",
      slug: "classic-tee",
    });
    // Idempotent.
    expect(await confirmBackInStock(d1, sub.token)).not.toBeNull();
    expect(await confirmBackInStock(d1, "nope")).toBeNull();

    fetchMock.mockClear();
    expect(await notifyBackInStock(env, d1, "var-1")).toBe(1);
    const [restock] = bodies(fetchMock);
    const unsub = `https://shop.example.com/api/shop/back-in-stock/unsubscribe?token=${sub.token}`;
    expect(restock.html).toContain(unsub);
    expect(restock.headers?.["List-Unsubscribe"]).toBe(`<${unsub}>`);
  });

  it("a confirmed subscribe (signed-in owner) is mailed without a link click", async () => {
    await subscribeBackInStock(d1, {
      variantId: "var-1",
      email: "me@example.com",
      confirmed: true,
    });
    const fetchMock = mailMock();
    expect(await notifyBackInStock(env, d1, "var-1")).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("a later confirmed subscribe confirms a pending row", async () => {
    await subscribeBackInStock(d1, {
      variantId: "var-1",
      email: "me@example.com",
    });
    const again = await subscribeBackInStock(d1, {
      variantId: "var-1",
      email: "me@example.com",
      confirmed: true,
    });
    expect(again).toMatchObject({ ok: true, deduped: true, confirmed: true });
  });

  it("unsubscribe deletes the signup; the token then does nothing", async () => {
    const sub = await subscribeBackInStock(d1, {
      variantId: "var-1",
      email: "fan@example.com",
      confirmed: true,
    });
    if (!sub.ok) throw new Error("subscribe failed");
    expect(await unsubscribeBackInStock(d1, sub.token)).toMatchObject({
      locale: "en",
    });
    expect(await unsubscribeBackInStock(d1, sub.token)).toBeNull();
    const fetchMock = mailMock();
    expect(await notifyBackInStock(env, d1, "var-1")).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("two restocks at once mail each subscriber once", async () => {
    await subscribeBackInStock(d1, {
      variantId: "var-1",
      email: "fan@example.com",
      confirmed: true,
    });
    const fetchMock = mailMock();
    const [a, b] = await Promise.all([
      notifyBackInStock(env, d1, "var-1"),
      notifyBackInStock(env, d1, "var-1"),
    ]);
    expect(a + b).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("prunes signups nobody confirmed", async () => {
    await subscribeBackInStock(d1, {
      variantId: "var-1",
      email: "victim@example.com",
    });
    await subscribeBackInStock(d1, {
      variantId: "var-1",
      email: "fan@example.com",
      confirmed: true,
    });
    const later = new Date(Date.now() + BIS_UNCONFIRMED_TTL_MS + 1000);
    expect(await pruneUnconfirmedBackInStock(d1, later)).toBe(1);
    const left = sqlite
      .prepare(`SELECT email FROM back_in_stock_subscriptions`)
      .all();
    expect(left).toEqual([{ email: "fan@example.com" }]);
  });

  it("migration 0039 keeps pre-existing signups mailable and gives them tokens", () => {
    const fresh = new Database(":memory:");
    const files = readdirSync(MIGRATIONS_DIR)
      .filter((f) => f.endsWith(".sql"))
      .sort();
    const before = files.filter((f) => f < "0039");
    const rest = files.filter((f) => f >= "0039");
    const apply = (list: string[]) => {
      for (const file of list) {
        const sql = readFileSync(`${MIGRATIONS_DIR}/${file}`, "utf8");
        for (const stmt of sql.split("--> statement-breakpoint")) {
          if (stmt.trim()) fresh.exec(stmt);
        }
      }
    };
    apply(before);
    seedVariant(fresh, "var-1");
    fresh
      .prepare(
        `INSERT INTO back_in_stock_subscriptions (id, variant_id, email, locale, created_at)
         VALUES ('s1', 'var-1', 'old@example.com', 'en', ?), ('s2', 'var-1', 'old2@example.com', 'en', ?)`,
      )
      .run(NOW, NOW);
    apply(rest);
    const rows = fresh
      .prepare(
        `SELECT token, confirmed_at FROM back_in_stock_subscriptions ORDER BY id`,
      )
      .all() as Array<{ token: string | null; confirmed_at: string | null }>;
    expect(rows.every((r) => r.confirmed_at === NOW)).toBe(true);
    expect(rows.every((r) => /^[0-9a-f]{32}$/.test(r.token ?? ""))).toBe(true);
    expect(rows[0].token).not.toBe(rows[1].token);
    fresh.close();
  });
});

describe("abandoned-checkout recovery", () => {
  beforeEach(() => seedVariant(sqlite, "var-1"));

  async function lapsedCheckout(email: string, updatedAt: string) {
    const svc = new CartService(d1);
    const cart = await svc.ensureCart({ sessionId: `sess-${email}` });
    await svc.addItem({ cartId: cart.id, variantId: "var-1", quantity: 2 });
    sqlite
      .prepare(
        `UPDATE shop_carts SET status = 'expired', email = ?, updated_at = ?,
           checkout_started_at = ?, session_id = ? WHERE id = ?`,
      )
      .run(email, updatedAt, updatedAt, `superseded:${cart.id}`, cart.id);
    return cart.id;
  }

  const now = new Date("2026-08-14T10:00:00.000Z");

  it("is off unless SHOP_ABANDONED_CART_EMAILS=on", () => {
    expect(abandonedCartEmailsEnabled({})).toBe(false);
    expect(
      abandonedCartEmailsEnabled({ SHOP_ABANDONED_CART_EMAILS: "on" }),
    ).toBe(true);
  });

  it("selects lapsed checkouts with an email, not open carts or converted buyers", async () => {
    const svc = new CartService(d1);
    const lapsed = await lapsedCheckout("a@example.com", NOW);
    // Too recent.
    await lapsedCheckout("b@example.com", "2026-08-14T09:00:00.000Z");
    // Bought later in another cart.
    await lapsedCheckout("c@example.com", NOW);
    sqlite
      .prepare(
        `INSERT INTO shop_orders
           (id, order_number, email, status, financial_status, fulfillment_status,
            provider_name, subtotal_satang, total_satang, created_at, updated_at)
         VALUES ('o1', 'KP-1', 'C@example.com', 'paid', 'paid', 'unfulfilled', 'beam', 1, 1, ?, ?)`,
      )
      .run("2026-08-13T00:00:00.000Z", "2026-08-13T00:00:00.000Z");
    // An open cart never qualifies.
    const open = await svc.ensureCart({ sessionId: "sess-open" });
    await svc.addItem({ cartId: open.id, variantId: "var-1", quantity: 1 });
    sqlite
      .prepare(`UPDATE shop_carts SET updated_at = ? WHERE id = ?`)
      .run(NOW, open.id);

    const eligible = await svc.listCartsForRecoveryEmail(now);
    expect(eligible.map((e) => e.cartId)).toEqual([lapsed]);
    expect(eligible[0].subtotalSatang).toBe(2 * 19900);

    await svc.markRecoveryEmailSent(lapsed, now);
    expect(await svc.listCartsForRecoveryEmail(now)).toEqual([]);
  });

  it("the restore token is signed, expires, and names the cart", async () => {
    const t = 1_000_000;
    const token = await signRestoreToken(SECRET, "cart-1", t);
    expect(await verifyRestoreToken(SECRET, token, t + 1)).toBe("cart-1");
    expect(
      await verifyRestoreToken(SECRET, token, t + RESTORE_TOKEN_TTL_MS + 1),
    ).toBeNull();
    expect(await verifyRestoreToken("other-secret", token, t + 1)).toBeNull();
    const [, exp, mac] = token.split(".");
    expect(
      await verifyRestoreToken(SECRET, `cart-2.${exp}.${mac}`, t + 1),
    ).toBeNull();
    expect(await verifyRestoreToken(SECRET, "cart-1", t)).toBeNull();
    expect(await verifyRestoreToken(undefined, token, t)).toBeNull();
  });

  it("the email carries a restore token, never the cart session id", async () => {
    const svc = new CartService(d1);
    const lapsed = await lapsedCheckout("a@example.com", NOW);
    sqlite
      .prepare(
        `UPDATE shop_carts SET session_id = 'secret-session' WHERE id = ?`,
      )
      .run(lapsed);
    const [cart] = await svc.listCartsForRecoveryEmail(now);
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal("fetch", fetchMock);
    const env = {
      RESEND_API_KEY: "re_test",
      RESEND_FROM: "shop@example.com",
      PUBLIC_SITE_URL: "https://shop.example.com",
      BETTER_AUTH_SECRET: SECRET,
    };
    expect(await sendAbandonedCartEmail(env, cart)).toBe(true);
    const html = (
      JSON.parse(
        (fetchMock.mock.calls[0][1] as RequestInit).body as string,
      ) as {
        html: string;
      }
    ).html;
    expect(html).not.toContain("secret-session");
    const restore = /restore=([^"&]+)/.exec(html)?.[1];
    expect(await verifyRestoreToken(SECRET, restore)).toBe(lapsed);

    // Without a signing secret there is no mail at all.
    fetchMock.mockClear();
    expect(
      await sendAbandonedCartEmail({ ...env, BETTER_AUTH_SECRET: "" }, cart),
    ).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("restoring copies items into the visitor's own cart, once", async () => {
    const svc = new CartService(d1);
    const lapsed = await lapsedCheckout("a@example.com", NOW);
    await svc.markRecoveryEmailSent(lapsed, now);
    const mine = await svc.ensureCart({ sessionId: "visitor" });

    expect(await svc.restoreRecoveredCart(lapsed, mine.id, now)).toBe(1);
    const items = await svc.listCartItems(mine.id);
    expect(items.map((i) => [i.variantId, i.quantity])).toEqual([["var-1", 2]]);
    // Single use — a second click (or a forwarded link) restores nothing.
    const other = await svc.ensureCart({ sessionId: "someone-else" });
    expect(await svc.restoreRecoveredCart(lapsed, other.id, now)).toBeNull();
    expect(await svc.listCartItems(other.id)).toEqual([]);
    // The visitor never takes over the old cart's session.
    const old = sqlite
      .prepare(`SELECT session_id, status FROM shop_carts WHERE id = ?`)
      .get(lapsed) as { session_id: string; status: string };
    expect(old.status).toBe("abandoned");
    expect(old.session_id).not.toBe("visitor");
  });

  it("a cart that was never emailed cannot be restored", async () => {
    const svc = new CartService(d1);
    const lapsed = await lapsedCheckout("a@example.com", NOW);
    const mine = await svc.ensureCart({ sessionId: "visitor" });
    expect(await svc.isRecoveredCartRestorable(lapsed)).toBe(false);
    expect(await svc.restoreRecoveredCart(lapsed, mine.id, now)).toBeNull();
  });

  describe("cart page: the link only offers, the button restores", () => {
    type LoadEvent = Parameters<typeof cartLoad>[0];
    type RestoreEvent = Parameters<typeof cartActions.restore>[0];
    const env = () => ({ DB: d1, BETTER_AUTH_SECRET: SECRET });

    function getCart(token: string, cookies: Cookies) {
      const url = new URL("https://shop.example.com/en/cart");
      url.searchParams.set("restore", token);
      return cartLoad({
        platform: { env: env() },
        cookies,
        locals: {
          user: null,
          content: { getSettings: async () => ({ enabledPlugins: ["shop"] }) },
        },
        depends: () => {},
        url,
      } as unknown as LoadEvent) as Promise<{
        items: unknown[];
        restoreOffer: { token: string } | { invalid: true } | null;
      }>;
    }

    async function postRestore(token: string, cookies: Cookies) {
      const body = new FormData();
      body.set("token", token);
      try {
        const result = await cartActions.restore({
          request: new Request("https://shop.example.com/en/cart?/restore", {
            method: "POST",
            body,
          }),
          platform: { env: env() },
          cookies,
          locals: {
            user: null,
            content: {
              getSettings: async () => ({ enabledPlugins: ["shop"] }),
            },
          },
          url: new URL("https://shop.example.com/en/cart?/restore"),
        } as unknown as RestoreEvent);
        return { result };
      } catch (thrown) {
        return { thrown: thrown as { status: number; location: string } };
      }
    }

    const sourceStatus = (id: string) =>
      (
        sqlite
          .prepare(`SELECT status FROM shop_carts WHERE id = ?`)
          .get(id) as {
          status: string;
        }
      ).status;

    it("a link scanner's GETs consume nothing; the customer's POST restores once", async () => {
      const svc = new CartService(d1);
      const lapsed = await lapsedCheckout("a@example.com", NOW);
      await svc.markRecoveryEmailSent(lapsed, now);
      const token = await signRestoreToken(SECRET, lapsed);
      const cartsBefore = sqlite
        .prepare(`SELECT count(*) AS n FROM shop_carts`)
        .get() as { n: number };

      // A mail scanner (no cookies) and a link previewer fetch the link.
      const scanner = jar();
      for (let i = 0; i < 3; i++) {
        const page = await getCart(token, scanner);
        expect(page.restoreOffer).toEqual({ token });
      }
      expect(scanner.getAll()).toEqual([]); // no cart cookie minted
      expect(sourceStatus(lapsed)).toBe("expired"); // token not used up
      expect(
        sqlite.prepare(`SELECT count(*) AS n FROM shop_carts`).get(),
      ).toEqual(cartsBefore); // no cart row created

      // The customer opens the link and presses the button.
      const customer = jar();
      expect((await getCart(token, customer)).restoreOffer).toEqual({ token });
      const { thrown } = await postRestore(token, customer);
      expect(thrown?.status).toBe(303);
      expect(thrown?.location).toBe("/en/cart"); // token dropped from the URL
      expect(sourceStatus(lapsed)).toBe("abandoned");
      const sessionId = customer.get("khaopad_shop_cart");
      expect(sessionId).toBeTruthy();
      const mine = await svc.findCart({ sessionId: sessionId!, userId: null });
      expect(
        (await svc.listCartItems(mine!.id)).map((i) => [
          i.variantId,
          i.quantity,
        ]),
      ).toEqual([["var-1", 2]]);

      // Still single use: the link now says so, and a replayed POST
      // (or a forwarded link) restores nothing and mints no cart.
      expect((await getCart(token, jar())).restoreOffer).toEqual({
        invalid: true,
      });
      const stranger = jar();
      const replay = await postRestore(token, stranger);
      expect(replay.thrown).toBeUndefined();
      expect(replay.result).toMatchObject({
        status: 410,
        data: { restoreInvalid: true },
      });
      expect(stranger.getAll()).toEqual([]);
    });

    it("an expired or forged token is refused on GET and POST", async () => {
      const svc = new CartService(d1);
      const lapsed = await lapsedCheckout("a@example.com", NOW);
      await svc.markRecoveryEmailSent(lapsed, now);
      const expired = await signRestoreToken(
        SECRET,
        lapsed,
        Date.now() - RESTORE_TOKEN_TTL_MS - 1,
      );
      const forged = await signRestoreToken("not-the-secret", lapsed);
      for (const token of [expired, forged, "garbage"]) {
        expect((await getCart(token, jar())).restoreOffer).toEqual({
          invalid: true,
        });
        const { result } = await postRestore(token, jar());
        expect(result).toMatchObject({ status: 410 });
      }
      expect(sourceStatus(lapsed)).toBe("expired");
    });
  });
});

describe("route wiring (source)", () => {
  const read = (p: string) =>
    readFileSync(new URL(`../../routes/${p}`, import.meta.url), "utf8");

  it("every public shop endpoint goes through the limiter", () => {
    expect(read("(www)/[locale]/lookup/+page.server.ts")).toMatch(
      /isRateLimited\([\s\S]*hitRateLimit\(/,
    );
    expect(read("api/shop/cart/discount/+server.ts")).toMatch(
      /SHOP_RATE_LIMITS\.discountFailures/,
    );
    expect(read("api/shop/checkout/start/+server.ts")).toMatch(
      /SHOP_RATE_LIMITS\.checkoutStart/,
    );
    expect(read("api/shop/checkout/pay/+server.ts")).toMatch(
      /SHOP_RATE_LIMITS\.checkoutPay/,
    );
    const bis = read("api/shop/back-in-stock/+server.ts");
    expect(bis).toMatch(/SHOP_RATE_LIMITS\.backInStockIp/);
    expect(bis).toMatch(/SHOP_RATE_LIMITS\.backInStockEmail/);
  });

  it("every email-proof order check passes a throttle", () => {
    const sources = [
      read("(www)/[locale]/order/[orderNumber]/+page.server.ts"),
      read("api/shop/checkout/pay/+server.ts"),
      readFileSync(
        new URL("./beam-reconcile.server.ts", import.meta.url),
        "utf8",
      ),
    ];
    for (const src of sources) {
      const calls = src.split("canViewOrder({").length - 1;
      const throttled = src.split("throttle: orderEmailThrottle(").length - 1;
      expect(calls).toBeGreaterThan(0);
      expect(throttled).toBe(calls);
    }
  });

  it("recovery mail is opt-in and the cart page verifies the token", () => {
    expect(read("api/shop/cron/sweep/+server.ts")).toMatch(
      /abandonedCartEmailsEnabled\(env\)/,
    );
    const cart = read("(www)/[locale]/cart/+page.server.ts");
    expect(cart).toMatch(/verifyRestoreToken\(/);
    // Consumed only by the POST action, never by the load (GET).
    const [loadSrc, actionsSrc] = cart.split("export const actions");
    expect(loadSrc).not.toMatch(/restoreRecoveredCart\(/);
    expect(actionsSrc).toMatch(/restoreRecoveredCart\(/);
  });
});
