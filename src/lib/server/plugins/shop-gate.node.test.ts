/**
 * The optional shop plugin's storefront gate (v5.1).
 *
 * With the shop switched off in Settings → Features, every engine shop
 * route (pages, form actions, /api/shop and /api/public/shop endpoints,
 * the bare redirects) must answer 404, and nothing may mint a cart
 * cookie. With it on, the same handlers must get past the gate.
 *
 * The gate is a call at the top of each ENGINE file, never a URL rule:
 * sites replace engine routes with their own files (a company catalogue
 * at /[locale]/products), and those must keep working with the shop off.
 * The last block pins that.
 */
import { describe, expect, it, vi } from "vitest";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { isShopEnabled, requestSettings, requireShopEnabled } from "./enabled";

vi.mock("$app/environment", () => ({ dev: false, browser: false }));

const root = process.cwd();
// Route modules import a lot on first load; the default 5s is tight.
const SLOW = 30_000;

function localsWith(settings: unknown, opts: { fail?: boolean } = {}) {
  const getSettings = vi.fn(async () => {
    if (opts.fail) throw new Error("D1 down");
    return settings;
  });
  return {
    locals: { content: { getSettings }, user: null, locale: "en" } as never,
    getSettings,
  };
}
const SHOP_OFF = { enabledPlugins: [] };
const SHOP_ON = { enabledPlugins: ["shop"] };

describe("requestSettings / isShopEnabled / requireShopEnabled", () => {
  it("reads settings once per request, however many callers ask", async () => {
    const { locals, getSettings } = localsWith(SHOP_ON);
    // The storefront layout and the page's gate run concurrently.
    const [a, b, c] = await Promise.all([
      requestSettings(locals),
      isShopEnabled(locals),
      requireShopEnabled(locals),
    ]);
    expect(a).toEqual(SHOP_ON);
    expect(b).toBe(true);
    expect(c).toBeUndefined();
    expect(getSettings).toHaveBeenCalledTimes(1);
  });

  it("reads again for the next request (per-request, not per-isolate)", async () => {
    const settings = { enabledPlugins: [] as string[] };
    const getSettings = vi.fn(async () => ({ ...settings }));
    const req = () => ({ content: { getSettings } }) as never;
    expect(await isShopEnabled(req())).toBe(false);
    settings.enabledPlugins = ["shop"]; // operator switches it on
    expect(await isShopEnabled(req())).toBe(true);
    expect(getSettings).toHaveBeenCalledTimes(2);
  });

  it("is off by default, and off when settings cannot be read", async () => {
    expect(await isShopEnabled(localsWith({}).locals)).toBe(false);
    expect(await isShopEnabled(localsWith(null).locals)).toBe(false);
    expect(
      await isShopEnabled(localsWith(SHOP_ON, { fail: true }).locals),
    ).toBe(false);
    expect(
      await isShopEnabled(localsWith({ enabledPlugins: "shop" }).locals),
    ).toBe(false);
  });

  it("404s while off", async () => {
    await expect(
      requireShopEnabled(localsWith(SHOP_OFF).locals),
    ).rejects.toMatchObject({ status: 404 });
  });
});

// ─── Every engine shop route ────────────────────────────────────────

type Fn = (event: unknown) => unknown;
const L = "../../../routes/(www)/[locale]";
const W = "../../../routes/(www)";
const A = "../../../routes/api";

/** Route module → its file, for the structural checks below. */
const ROUTES: Array<[string, () => Promise<Record<string, unknown>>]> = [
  [
    "(www)/[locale]/products/+page.server.ts",
    () => import(`${L}/products/+page.server`),
  ],
  [
    "(www)/[locale]/products/[slug]/+page.server.ts",
    () => import(`${L}/products/[slug]/+page.server`),
  ],
  [
    "(www)/[locale]/collections/+page.server.ts",
    () => import(`${L}/collections/+page.server`),
  ],
  [
    "(www)/[locale]/collections/[slug]/+page.server.ts",
    () => import(`${L}/collections/[slug]/+page.server`),
  ],
  [
    "(www)/[locale]/cart/+page.server.ts",
    () => import(`${L}/cart/+page.server`),
  ],
  [
    "(www)/[locale]/checkout/+page.server.ts",
    () => import(`${L}/checkout/+page.server`),
  ],
  [
    "(www)/[locale]/order/[orderNumber]/+page.server.ts",
    () => import(`${L}/order/[orderNumber]/+page.server`),
  ],
  [
    "(www)/[locale]/lookup/+page.server.ts",
    () => import(`${L}/lookup/+page.server`),
  ],
  [
    "(www)/[locale]/account/+page.server.ts",
    () => import(`${L}/account/+page.server`),
  ],
  ["(www)/cart/+server.ts", () => import(`${W}/cart/+server`)],
  ["(www)/checkout/+server.ts", () => import(`${W}/checkout/+server`)],
  ["(www)/lookup/+server.ts", () => import(`${W}/lookup/+server`)],
  [
    "(www)/order/[orderNumber]/+server.ts",
    () => import(`${W}/order/[orderNumber]/+server`),
  ],
  [
    "(www)/discount/[code]/+server.ts",
    () => import(`${W}/discount/[code]/+server`),
  ],
  ["api/shop/cart/+server.ts", () => import(`${A}/shop/cart/+server`)],
  [
    "api/shop/cart/discount/+server.ts",
    () => import(`${A}/shop/cart/discount/+server`),
  ],
  [
    "api/shop/checkout/start/+server.ts",
    () => import(`${A}/shop/checkout/start/+server`),
  ],
  [
    "api/shop/checkout/pay/+server.ts",
    () => import(`${A}/shop/checkout/pay/+server`),
  ],
  [
    "api/shop/checkout/summary/+server.ts",
    () => import(`${A}/shop/checkout/summary/+server`),
  ],
  [
    "api/shop/shipping/quotes/+server.ts",
    () => import(`${A}/shop/shipping/quotes/+server`),
  ],
  [
    "api/shop/order/[orderNumber]/status/+server.ts",
    () => import(`${A}/shop/order/[orderNumber]/status/+server`),
  ],
  [
    "api/shop/back-in-stock/+server.ts",
    () => import(`${A}/shop/back-in-stock/+server`),
  ],
  [
    "api/shop/back-in-stock/confirm/+server.ts",
    () => import(`${A}/shop/back-in-stock/confirm/+server`),
  ],
  [
    "api/shop/back-in-stock/unsubscribe/+server.ts",
    () => import(`${A}/shop/back-in-stock/unsubscribe/+server`),
  ],
  [
    "api/shop/cron/sweep/+server.ts",
    () => import(`${A}/shop/cron/sweep/+server`),
  ],
  [
    "api/shop/webhook/beam/+server.ts",
    () => import(`${A}/shop/webhook/beam/+server`),
  ],
  [
    "api/shop/webhook/stripe/+server.ts",
    () => import(`${A}/shop/webhook/stripe/+server`),
  ],
  [
    "api/public/shop/products/+server.ts",
    () => import(`${A}/public/shop/products/+server`),
  ],
  [
    "api/public/shop/products/[slug]/+server.ts",
    () => import(`${A}/public/shop/products/[slug]/+server`),
  ],
  [
    "api/public/shop/collections/+server.ts",
    () => import(`${A}/public/shop/collections/+server`),
  ],
  [
    "api/public/shop/search/+server.ts",
    () => import(`${A}/public/shop/search/+server`),
  ],
  ["api/reviews/+server.ts", () => import(`${A}/reviews/+server`)],
];

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;

/** Every gated entry point a module exports: load, each action, each method. */
function entryPoints(mod: Record<string, unknown>): Array<[string, Fn]> {
  const out: Array<[string, Fn]> = [];
  if (typeof mod.load === "function") out.push(["load", mod.load as Fn]);
  const actions = mod.actions as Record<string, Fn> | undefined;
  for (const [name, fn] of Object.entries(actions ?? {})) {
    out.push([`actions.${name}`, fn]);
  }
  for (const m of METHODS) {
    if (typeof mod[m] === "function") out.push([m, mod[m] as Fn]);
  }
  return out;
}

/**
 * A request with NO platform bindings and a cookie jar that records
 * writes. Past the gate, a handler then fails on the missing platform
 * (503) or similar; what matters is whether the gate let it through.
 */
function event(settings: unknown) {
  const { locals, getSettings } = localsWith(settings);
  const set = vi.fn();
  const url = new URL("https://shop.example/en/products/x?discount=A");
  return {
    getSettings,
    setCookie: set,
    event: {
      locals,
      url,
      params: { locale: "en", slug: "x", orderNumber: "KP-1", code: "A" },
      request: new Request(url, { method: "POST", body: new FormData() }),
      cookies: { get: () => undefined, getAll: () => [], set, delete: set },
      platform: undefined,
      depends: () => {},
      parent: async () => ({}),
      setHeaders: () => {},
      getClientAddress: () => "203.0.113.1",
      fetch: async () => new Response(null, { status: 599 }),
    },
  };
}

async function outcome(fn: Fn, ev: unknown): Promise<number | "ok"> {
  try {
    const res = await fn(ev);
    return res instanceof Response ? res.status : "ok";
  } catch (err) {
    const status = (err as { status?: number })?.status;
    return typeof status === "number" ? status : 500;
  }
}

describe("shop OFF: every engine shop route 404s", () => {
  for (const [file, load] of ROUTES) {
    it(
      file,
      async () => {
        const points = entryPoints(await load());
        expect(points.length).toBeGreaterThan(0);
        for (const [name, fn] of points) {
          const { event: ev, setCookie } = event(SHOP_OFF);
          expect(`${name}: ${await outcome(fn, ev)}`).toBe(`${name}: 404`);
          // No cart (or any other) cookie on the way out.
          expect(setCookie).not.toHaveBeenCalled();
        }
      },
      SLOW,
    );
  }
});

describe("shop ON: the same handlers get past the gate", () => {
  for (const [file, load] of ROUTES) {
    it(
      file,
      async () => {
        for (const [name, fn] of entryPoints(await load())) {
          const { event: ev, getSettings } = event(SHOP_ON);
          const result = await outcome(fn, ev);
          // With no platform they stop at 503/401/400/redirects etc., but
          // never at the gate's 404.
          expect(`${name}: ${result === 404 ? "gated" : "passed"}`).toBe(
            `${name}: passed`,
          );
          expect(getSettings.mock.calls.length).toBeLessThanOrEqual(2);
        }
      },
      SLOW,
    );
  }
});

// ─── Structural: the gate is in the files, never on the URL ─────────

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

describe("the gate is not URL-based", () => {
  it("covers every /api/shop and /api/public/shop endpoint", () => {
    const listed = new Set(ROUTES.map(([f]) => f));
    const files = [
      ...walk(join(root, "src/routes/api/shop")),
      ...walk(join(root, "src/routes/api/public/shop")),
    ]
      .filter((f) => f.endsWith("+server.ts"))
      .map((f) => relative(join(root, "src/routes"), f));
    expect(files.length).toBeGreaterThan(15);
    for (const f of files) expect(listed, f).toContain(f);
  });

  it("each listed engine file calls requireShopEnabled itself", () => {
    for (const [file] of ROUTES) {
      const src = readFileSync(join(root, "src/routes", file), "utf8");
      expect(src, file).toMatch(
        /import \{ requireShopEnabled \} from "\$lib\/server\/plugins\/enabled";/,
      );
      expect(src, file).toMatch(/await requireShopEnabled\(locals\);/);
    }
  });

  it("no layout guard sits above a storefront path a site may own", () => {
    // A +layout.server.ts here would 404 a site's own /products page too.
    for (const dir of [
      "products",
      "collections",
      "cart",
      "checkout",
      "order",
      "lookup",
      "account",
    ]) {
      const p = join(
        root,
        "src/routes/(www)/[locale]",
        dir,
        "+layout.server.ts",
      );
      expect(existsSync(p), p).toBe(false);
    }
    const layouts = [
      "src/routes/(www)/+layout.server.ts",
      "src/routes/+layout.server.ts",
    ].filter((p) => existsSync(join(root, p)));
    for (const p of layouts) {
      expect(readFileSync(join(root, p), "utf8"), p).not.toMatch(
        /requireShopEnabled|requirePluginEnabled/,
      );
    }
  });

  it("no hook gates the shop by path", () => {
    const hooks = readFileSync(join(root, "src/hooks.server.ts"), "utf8");
    expect(hooks).not.toMatch(
      /requireShopEnabled|isShopEnabled|enabledPlugins/,
    );
    // The one hook that asks is ?discount= (a query parameter, on any
    // page), and it only declines to act; it never answers 404.
    const discount = readFileSync(
      join(root, "src/lib/server/shop/discount-link.ts"),
      "utf8",
    );
    expect(discount).not.toMatch(/requireShopEnabled/);
    expect(discount).toMatch(
      /isShopEnabled\(event\.locals\)\)\) return resolve\(event\)/,
    );
  });

  it("the gate takes only locals: it cannot see the URL", () => {
    expect(requireShopEnabled.length).toBe(1);
    expect(isShopEnabled.length).toBe(1);
  });

  it(
    "a site's own non-shop page at /en/products renders with the shop off",
    async () => {
      // What a site that replaced products/+page.server.ts actually runs
      // on /en/products: the ENGINE storefront layout load, then ITS OWN
      // page load (which has no gate). Neither may 404.
      const { load: layoutLoad } = await import(`${W}/+layout.server`);
      const customCatalogLoad = async ({ locals }: { locals: App.Locals }) => ({
        models: ["V-100", "V-200"],
        settingsSeen: Boolean(await requestSettings(locals)),
      });
      const { locals, getSettings } = localsWith(SHOP_OFF);
      Object.assign(locals as object, {
        content: {
          getSettings,
          getPageBySlug: async () => null,
          listNavigationMenus: async () => [],
          getNavigationMenu: async () => null,
        },
      });
      const ev = {
        locals,
        url: new URL("https://company.example/en/products"),
        params: { locale: "en" },
        cookies: { get: () => undefined },
        platform: undefined,
        depends: () => {},
      };
      const [layout, page] = await Promise.all([
        (layoutLoad as Fn)(ev) as Promise<Record<string, unknown>>,
        customCatalogLoad(ev as never),
      ]);
      expect(page.models).toEqual(["V-100", "V-200"]);
      expect(layout.hasShop).toBe(false);
      expect(layout.cartItemCount).toBe(0);
      // Layout and page shared one settings read.
      expect(getSettings).toHaveBeenCalledTimes(1);
    },
    SLOW,
  );
});
