import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import {
  createNavRegistry,
  listNavGroups,
  pluginGroupOrder,
  type NavGroup,
  type NavItem,
} from "./sidebar-nav";

// The behaviour tests below import the real module. `@lucide/svelte`
// would need Svelte-aware resolution, and icons are irrelevant to
// ordering, so every named icon resolves to the same stub.
vi.mock("@lucide/svelte", () => {
  const Icon = (): null => null;
  return new Proxy(
    {},
    {
      get: (_t, key) => (key === "then" ? undefined : Icon),
      has: () => true,
    },
  );
});
// Vitest's module runner cannot evaluate the registrations → plugin →
// sidebar-nav cycle at all (the plugin sees `registerNavGroup` as not
// yet defined; see the note above on why vitest is not the production
// pipeline). The side-effect import is stubbed and the real plugin
// modules are imported explicitly in the "real registry" block, after
// core. The plugin-first order the production bundle produces is
// covered against `createNavRegistry()` directly.
vi.mock("$lib/plugins/registrations", () => ({ _pluginModules: [] }));

/**
 * Regression guard for the outage that took the demo down on EVERY route
 * with a Worker 1101:
 *
 *   TypeError: Cannot read properties of undefined (reading 'get')
 *       at registerNavGroup (sidebar-nav.js)
 *
 * ## The bug
 *
 * `sidebar-nav.ts` imports `$lib/plugins/registrations` at the bottom as
 * a side effect, so plugin `registerNavGroup()` calls execute during that
 * module's OWN evaluation. The registry was a top-level
 * `const registry = new Map()`, and the bundler hoisted those calls above
 * it.
 *
 * ## Why this asserts on SOURCE rather than importing the module
 *
 * Two reasons, both honest limitations rather than convenience:
 *
 * 1. Importing it pulls in `@lucide/svelte`, which needs Svelte-aware
 *    resolution. Adding that plugin would drag SvelteKit build context
 *    into unit tests for no gain.
 * 2. More importantly, importing would NOT reproduce the bug. Vitest's
 *    esbuild pipeline orders modules differently from the production
 *    Rollup build — which is precisely why `check`, `build` AND a green
 *    deploy all missed it.
 *
 * So the durable guard is structural: assert the registry is never
 * eagerly constructed at module scope. That property is what makes
 * evaluation order irrelevant.
 */
const SOURCE = new URL("./sidebar-nav.ts", import.meta.url).pathname;

describe("sidebar-nav module initialization", () => {
  const source: string = readFileSync(SOURCE, "utf8");

  it("does not construct the registry at module scope", () => {
    // This exact shape is what broke: any plugin registration hoisted
    // above it throws.
    expect(source).not.toMatch(/^const registry\s*=\s*new Map/m);
  });

  it("reads the registry through an accessor so order cannot matter", () => {
    expect(source).toMatch(/function registry\(\)/);
    expect(source).toMatch(/if \(!_registry\)/);
  });

  it("routes every registry access through the accessor", () => {
    // A single missed call site reintroduces the crash for one path only,
    // which is worse than the original because it fails conditionally.
    const offenders: string[] = source
      .split("\n")
      .map((line: string, i: number): string =>
        /\bregistry\.(get|set|entries|has|delete)\b/.test(line) &&
        !line.includes("registry().")
          ? `${i + 1}: ${line.trim()}`
          : "",
      )
      .filter((s: string): boolean => s !== "");
    expect(offenders).toEqual([]);
  });

  it("still imports plugin registrations as a side effect", () => {
    // That import is what makes ordering fragile. If it is ever removed,
    // these guards become dead weight and should be reconsidered rather
    // than left as cargo cult.
    expect(source).toMatch(/import ["']\$lib\/plugins\/registrations["']/);
  });

  it("declares the registry with `var`, not `let` — TDZ safety", () => {
    // `let` sits in the Temporal Dead Zone until its declaration runs.
    // This module side-effect-imports $lib/plugins/registrations at the
    // bottom, and the bundler hoisted those plugin calls ABOVE the
    // declaration in production — every admin page threw
    // "Cannot access 'pe' before initialization" and rendered 500.
    // `var` is hoisted and initialized to undefined, so the lazy guard
    // works no matter the evaluation order.
    expect(source).toMatch(/var _registry:/);
    expect(source).not.toMatch(/let _registry:/);
  });
});

// ─── Behaviour: deterministic group order + late item registration ──

const Icon = (() => null) as unknown as NavItem["icon"];
const item = (href: string, extra: Partial<NavItem> = {}): NavItem => ({
  href: href as NavItem["href"],
  label: () => href,
  icon: Icon,
  ...extra,
});
const group = (
  id: string,
  hrefs: string[],
  extra: Partial<NavGroup> = {},
): NavGroup => ({
  id,
  title: () => id,
  items: hrefs.map((h) => item(h)),
  ...extra,
});
const shape = (groups: ReadonlyArray<NavGroup>): string[][] =>
  groups.map((g) => [g.id, ...g.items.map((i) => i.href)]);

describe("nav registry ordering", () => {
  it("sorts core groups above a plugin group registered BEFORE them", () => {
    // The production bundle evaluates plugin modules first (the plugin
    // import in sidebar-nav.ts is hoisted), so this is the real order.
    const r = createNavRegistry();
    r.registerNavGroup(group("hello", ["/admin/hello"]));
    r.registerNavGroup(group("shop", ["/admin/shop/products"]));
    r.registerNavGroup(group("main", ["/admin/dashboard"], { order: 10 }));
    r.registerNavGroup(group("taxonomy", ["/admin/tags"], { order: 20 }));
    r.registerNavGroup(group("admin", ["/admin/settings"], { order: 30 }));

    expect(r.listNavGroups().map((g) => g.id)).toEqual([
      "main",
      "taxonomy",
      "admin",
      // Plugin groups share the default order; ties keep registration
      // order, so this matches on server and client alike.
      "hello",
      "shop",
    ]);
  });

  it("gives groups without an explicit order the plugin default", () => {
    const r = createNavRegistry();
    r.registerNavGroup(group("p", []));
    expect(r.listNavGroups()[0].order).toBe(pluginGroupOrder());
    expect(pluginGroupOrder()).toBeGreaterThan(30);
  });

  it("lets a group opt into an explicit position", () => {
    const r = createNavRegistry();
    r.registerNavGroup(group("main", [], { order: 10 }));
    r.registerNavGroup(group("admin", [], { order: 30 }));
    r.registerNavGroup(group("pinned", [], { order: 15 }));
    expect(r.listNavGroups().map((g) => g.id)).toEqual([
      "main",
      "pinned",
      "admin",
    ]);
  });

  it("updates order on re-registration only when one is given", () => {
    const r = createNavRegistry();
    r.registerNavGroup(group("a", [], { order: 50 }));
    r.registerNavGroup(group("b", [], { order: 40 }));
    r.registerNavGroup(group("a", []));
    expect(r.listNavGroups().map((g) => g.id)).toEqual(["b", "a"]);
    r.registerNavGroup(group("a", [], { order: 1 }));
    expect(r.listNavGroups().map((g) => g.id)).toEqual(["a", "b"]);
  });
});

describe("registerNavItem before its group exists", () => {
  it("queues the item and attaches it after the group's own items", () => {
    const r = createNavRegistry();
    r.registerNavItem("main", item("/admin/reports", { plugin: "shop" }));
    // Nothing to show yet: a queued item has no group to render in.
    expect(r.listNavGroups()).toEqual([]);

    r.registerNavGroup(
      group("main", ["/admin/dashboard", "/admin/articles"], { order: 10 }),
    );
    expect(shape(r.listNavGroups())).toEqual([
      ["main", "/admin/dashboard", "/admin/articles", "/admin/reports"],
    ]);
  });

  it("keeps queued items in call order and drops duplicate hrefs", () => {
    const r = createNavRegistry();
    r.registerNavItem("shop", item("/admin/reviews"));
    r.registerNavItem("shop", item("/admin/other"));
    r.registerNavItem("shop", item("/admin/reviews"));
    // A queued href the group itself declares is not added twice.
    r.registerNavItem("shop", item("/admin/shop/products"));
    r.registerNavGroup(group("shop", ["/admin/shop/products"]));
    expect(shape(r.listNavGroups())).toEqual([
      ["shop", "/admin/shop/products", "/admin/reviews", "/admin/other"],
    ]);
  });

  it("drains the queue once: later items append normally", () => {
    const r = createNavRegistry();
    r.registerNavItem("main", item("/admin/early"));
    r.registerNavGroup(group("main", ["/admin/dashboard"], { order: 10 }));
    r.registerNavItem("main", item("/admin/late"));
    // Re-registering the group must not replay the drained queue.
    r.registerNavGroup(group("main", ["/admin/dashboard"], { order: 10 }));
    expect(shape(r.listNavGroups())).toEqual([
      ["main", "/admin/dashboard", "/admin/early", "/admin/late"],
    ]);
  });

  it("still gates a queued item by its owning plugin", () => {
    const r = createNavRegistry();
    r.registerNavItem("main", item("/admin/reports", { plugin: "shop" }));
    r.registerNavGroup(group("main", ["/admin/dashboard"], { order: 10 }));
    expect(shape(r.listNavGroups([]))).toEqual([["main", "/admin/dashboard"]]);
    expect(shape(r.listNavGroups(["shop"]))).toEqual([
      ["main", "/admin/dashboard", "/admin/reports"],
    ]);
  });
});

describe("the real registry (core + bundled plugins)", async () => {
  // Same plugins, same order as registrations.ts.
  await import("$plugins/hello");
  await import("$plugins/shop");
  await import("$plugins/reviews");
  // hello is opt-in, so it is enabled here to keep its slot asserted.
  const groups = listNavGroups(["shop", "hello"]);
  const ids = groups.map((g) => g.id);

  it("orders groups by task: Home, Content, Shop, Site, plugins, Administration", () => {
    // Admin redesign PR1. Shop sits between the core groups on purpose
    // (explicit order 30); other plugin groups (hello) default below
    // core; Administration (order 2000) closes the list.
    expect(ids).toEqual([
      "main",
      "content",
      "shop",
      "taxonomy",
      "hello",
      "admin",
    ]);
  });

  it("puts Reports in the shop group with the rest of the store", () => {
    const shop = groups.find((g) => g.id === "shop")!;
    const hrefs = shop.items.map((i) => i.href);
    expect(hrefs[0]).toBe("/admin/shop/orders");
    expect(hrefs).toContain("/admin/reports");
    const main = groups.find((g) => g.id === "main")!;
    expect(main.items.map((i) => i.href)).toEqual([
      "/admin/dashboard",
      "/admin/analytics",
    ]);
  });

  it("keeps every pre-redesign destination in the registry (nothing lost)", () => {
    const hrefs = groups.flatMap((g) => g.items.map((i) => i.href));
    for (const href of [
      "/admin/dashboard",
      "/admin/analytics",
      "/admin/articles",
      "/admin/pages",
      "/admin/media",
      "/admin/navigation",
      "/admin/content",
      "/admin/specs",
      "/admin/categories",
      "/admin/tags",
      "/admin/blocks",
      "/admin/forms",
      "/admin/comments",
      "/admin/profile",
      "/admin/users",
      "/admin/audit",
      "/admin/subscribers",
      "/admin/webhooks",
      "/admin/api-keys",
      "/admin/settings/secrets",
      "/admin/settings/connections",
      "/admin/settings",
      "/admin/shop/products",
      "/admin/shop/collections",
      "/admin/shop/orders",
      "/admin/shop/discounts",
      "/admin/reports",
      "/admin/reviews",
      "/admin/hello",
    ]) {
      expect(hrefs, href).toContain(href);
    }
  });

  it("attaches the reviews plugin's item to the shop group", () => {
    const shop = groups.find((g) => g.id === "shop")!;
    expect(shop.items.map((i) => i.href)).toContain("/admin/reviews");
  });

  it("hides Reports when the shop plugin is off", () => {
    const hrefs = listNavGroups([]).flatMap((g) => g.items.map((i) => i.href));
    expect(hrefs).not.toContain("/admin/reports");
  });
});

describe("mobile shell and IA helpers", async () => {
  const mod = await import("./sidebar-nav");
  await import("$plugins/shop");
  await import("$plugins/reviews");
  const {
    isNavItemActive,
    mobileTabItems,
    settingsHubSection,
    isSettingsHubGroup,
  } = mod;
  const visibleFor = (role: string, plugins: string[]) =>
    mod
      .listNavGroups(plugins)
      .filter((g) => !isSettingsHubGroup(g.id))
      .flatMap((g) => g.items)
      .filter(
        (it) => !it.roles || (it.roles as readonly string[]).includes(role),
      );

  it("lights the combined taxonomy entry on both of its routes", () => {
    const all = mod.listNavGroups(["shop"]).flatMap((g) => g.items);
    const tax = all.find((i) => i.href === "/admin/categories")!;
    expect(tax.aliases).toContain("/admin/tags");
    expect(isNavItemActive("/admin/tags", tax, all)).toBe(true);
    expect(isNavItemActive("/admin/categories", tax, all)).toBe(true);
    expect(isNavItemActive("/admin/articles", tax, all)).toBe(false);
  });

  it("keeps Tags in the registry for ⌘K but out of the sidebar", () => {
    const tags = mod
      .listNavGroups([])
      .flatMap((g) => g.items)
      .find((i) => i.href === "/admin/tags")!;
    expect(tags.inSidebar).toBe(false);
  });

  it("a more specific item still owns its sub-path", () => {
    const all = mod.listNavGroups([]).flatMap((g) => g.items);
    const settings = all.find((i) => i.href === "/admin/settings")!;
    expect(isNavItemActive("/admin/settings/secrets", settings, all)).toBe(
      false,
    );
  });

  it("tab bar: Home, Orders, Products, Articles with the shop on", () => {
    expect(
      mobileTabItems(visibleFor("admin", ["shop"])).map((i) => i.href),
    ).toEqual([
      "/admin/dashboard",
      "/admin/shop/orders",
      "/admin/shop/products",
      "/admin/articles",
    ]);
  });

  it("tab bar: Home, Articles, Pages, Media with the shop off", () => {
    expect(mobileTabItems(visibleFor("admin", [])).map((i) => i.href)).toEqual([
      "/admin/dashboard",
      "/admin/articles",
      "/admin/pages",
      "/admin/media",
    ]);
  });

  it("tab bar respects roles: an author never gets Orders or Pages", () => {
    const hrefs = mobileTabItems(visibleFor("author", ["shop"])).map(
      (i) => i.href,
    );
    expect(hrefs).not.toContain("/admin/shop/orders");
    expect(hrefs).not.toContain("/admin/pages");
    expect(hrefs[0]).toBe("/admin/dashboard");
  });

  it("every Administration item has a Settings hub section", () => {
    const admin = mod
      .listNavGroups(["shop"])
      .find((g) => isSettingsHubGroup(g.id))!;
    for (const it of admin.items) {
      if (it.href === "/admin/settings" || it.href === "/admin/profile")
        continue;
      expect(settingsHubSection(it.href), it.href).not.toBe("more");
    }
  });

  it("quick-create shortcuts point at real create routes", () => {
    expect(mod.quickCreateItems().map((i) => i.href)).toEqual([
      "/admin/articles/new",
      "/admin/pages/new",
      "/admin/shop/products/new",
    ]);
  });
});
