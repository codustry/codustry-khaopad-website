import type { LucideIcon } from "@lucide/svelte";
import type { Pathname } from "$app/types";
import {
  LayoutDashboard,
  FileText,
  FilePlus,
  Image as ImageIcon,
  Database,
  Folder,
  Menu as MenuIcon,
  Tag,
  Users,
  Settings,
  ScrollText,
  ShieldCheck,
  Radar,
  Puzzle,
  Inbox,
  Mail,
  MessageSquare,
  Webhook,
  KeyRound,
  Ruler,
  Plug,
  Blocks,
  UserCircle,
  TrendingUp,
  Search,
  Package,
  Bot,
  Signpost,
  CloudDownload,
} from "@lucide/svelte";
import * as m from "$lib/paraglide/messages";
import { isPluginEnabled } from "$lib/plugins/optional";

export type NavItem = {
  href: Pathname;
  /** Localized label (called at render time) */
  label: () => string;
  icon: LucideIcon;
  /** Roles that can see this item. Empty = visible to everyone signed in. */
  roles?: ReadonlyArray<"super_admin" | "admin" | "editor" | "author">;
  /**
   * Owning plugin slug (#193). When the slug names an OPTIONAL plugin,
   * the entry is hidden unless the site enabled it. Set this on items a
   * plugin appends to a group it does not own — e.g. shop's
   * `/admin/reports` in the core "main" group, which otherwise survives
   * hiding the Shop group.
   */
  plugin?: string;
  /**
   * Other paths this entry stands for. The entry lights up on them too,
   * e.g. "Categories & tags" on /admin/tags (one entry, two tab routes).
   */
  aliases?: ReadonlyArray<Pathname>;
  /**
   * `false` keeps the item in the registry (⌘K finds it) but out of the
   * sidebar and the mobile tab bar, because another entry already
   * covers it (Tags → "Categories & tags").
   */
  inSidebar?: false;
};

export type NavGroup = {
  /** Stable key used for localStorage open/close state */
  id: string;
  /** Localized group title (shown above items, hidden in collapsed mode) */
  title: () => string;
  items: ReadonlyArray<NavItem>;
  /**
   * Owning plugin slug (#193). Hides the whole group (title + items)
   * while an optional plugin is switched off. Defaults to the group id
   * on registration, which is the plugin slug by convention — so a
   * plugin group needs no extra wiring to be gateable.
   */
  plugin?: string;
  /**
   * Sort key for the sidebar. Lower renders first; ties keep
   * registration order. Core groups use 10/20/30; a group registered
   * without an `order` gets `PLUGIN_GROUP_ORDER` (1000), so plugin
   * groups always sort below core no matter which module evaluated
   * first. A plugin may pass its own value to sit elsewhere on purpose.
   */
  order?: number;
};

/**
 * Default sort key for groups registered without an `order`. Exported
 * for tests and plugin authors. A function, not a top-level `const`,
 * because registration can run before this module's body (see the TDZ
 * notes on `_registry` below), and a hoisted function declaration is
 * the only module-level binding that is safe to read that early.
 */
export function pluginGroupOrder(): number {
  return 1000;
}

/**
 * Runtime nav registry.
 *
 * Core groups + items are seeded at module load (below). Plugins call
 * `registerNavGroup()` or `registerNavItem()` at boot to contribute
 * their own entries — plugin groups appear after core groups in the
 * sidebar; plugin items appended to an existing group appear after
 * that group's core items.
 *
 * ## Order does not depend on evaluation order
 *
 * The side-effect import of `$lib/plugins/registrations` at the bottom
 * of this file is hoisted like every ES import, and the
 * registrations → plugin → sidebar-nav cycle means plugin modules can
 * (and in the production bundle do) register BEFORE the core groups
 * below. So neither group order nor group existence may rely on who
 * ran first:
 *
 * - Groups are sorted by `order` in `listNavGroups()`; insertion order
 *   only breaks ties (plugin groups among themselves).
 * - `registerNavItem()` on a group that does not exist yet queues the
 *   item; `registerNavGroup()` drains the queue for its id, appending
 *   the queued items after the group's own items.
 *
 * `listNavGroups()` returns a fresh snapshot
 * on each call — do NOT hold onto the reference across plugin
 * registrations, or you'll miss late-registering plugins.
 */
type RegistryEntry = {
  title: () => string;
  items: NavItem[];
  /** Owning plugin slug — see NavGroup.plugin (#193). */
  plugin?: string;
  order: number;
};

/**
 * One nav registry: groups plus items queued for groups that do not
 * exist yet. The module keeps a single lazily-created instance (see
 * `registry()`); tests create their own through `createNavRegistry()`
 * so they can register in any order without the core seed.
 */
export type NavRegistry = {
  registerNavGroup(group: NavGroup): void;
  registerNavItem(groupId: string, item: NavItem): void;
  listNavGroups(
    enabledPlugins?: ReadonlyArray<string> | null,
  ): ReadonlyArray<NavGroup>;
};

/**
 * Build an empty registry. A hoisted function declaration, so plugin
 * registrations that run before this module's body can still call it.
 * All state lives in the closure, never at module scope.
 */
export function createNavRegistry(): NavRegistry {
  const groups = new Map<string, RegistryEntry>();
  // Items targeting a group id nobody has registered yet, in call order.
  const pending = new Map<string, NavItem[]>();

  const addItem = (items: NavItem[], item: NavItem): void => {
    if (!items.some((i) => i.href === item.href)) items.push(item);
  };

  return {
    registerNavGroup(group) {
      const existing = groups.get(group.id);
      if (existing) {
        existing.title = group.title;
        if (group.order !== undefined) existing.order = group.order;
        // Merge items — new ones appended, preserving core order.
        for (const item of group.items) addItem(existing.items, item);
        return;
      }
      const entry: RegistryEntry = {
        title: group.title,
        items: [],
        // Default the owner to the group id: plugin groups are named
        // after their slug by convention (`src/plugins/<slug>` → group
        // id `<slug>`), so an optional plugin is gated without opting in
        // to extra wiring. Core group ids ("main", "taxonomy", "admin")
        // are not optional slugs, so this is inert for them.
        plugin: group.plugin ?? group.id,
        order: group.order ?? pluginGroupOrder(),
      };
      for (const item of group.items) addItem(entry.items, item);
      // Items registered before the group existed land after its own.
      for (const item of pending.get(group.id) ?? []) {
        addItem(entry.items, item);
      }
      pending.delete(group.id);
      groups.set(group.id, entry);
    },

    registerNavItem(groupId, item) {
      const group = groups.get(groupId);
      if (group) {
        addItem(group.items, item);
        return;
      }
      const queued = pending.get(groupId) ?? [];
      addItem(queued, item);
      pending.set(groupId, queued);
    },

    listNavGroups(enabledPlugins) {
      const gate = (owner: string | undefined): boolean =>
        // No argument at all = "don't gate", distinct from an empty
        // array, which means "nothing optional is enabled".
        enabledPlugins === undefined ||
        isPluginEnabled(owner ?? "", enabledPlugins);

      return (
        Array.from(groups.entries())
          // Array.prototype.sort is stable (ES2019), so equal `order`
          // keeps insertion order.
          .sort(([, a], [, b]) => a.order - b.order)
          .filter(([, entry]) => gate(entry.plugin))
          .map(([id, { title, items, plugin, order }]) => ({
            id,
            title,
            plugin,
            order,
            // Items carry their own owner so a plugin that appends into
            // a CORE group (shop's /admin/reports in "main") is gated
            // too — hiding the Shop group alone would leave that entry
            // behind.
            items: items.filter((it) =>
              gate(it.plugin),
            ) as ReadonlyArray<NavItem>,
          }))
      );
    },
  };
}

/**
 * Lazily-initialized so registration cannot depend on module evaluation
 * ORDER.
 *
 * This file imports `$lib/plugins/registrations` at the bottom as a
 * side effect, so plugin `registerNavGroup()` calls run during this
 * module's own initialization. A bundler is free to hoist those calls
 * above a top-level `const registry = new Map()`, at which point every
 * request throws:
 *
 *   TypeError: Cannot read properties of undefined (reading 'get')
 *       at registerNavGroup (sidebar-nav.js)
 *
 * That is not hypothetical — it took the demo deployment down with a
 * Worker 1101 on every route, including /api/health, after an unrelated
 * icon import shifted the import graph enough to change the order.
 *
 * Reading through this accessor makes the order irrelevant: whoever
 * touches the registry first creates it.
 */
// `var`, deliberately — NOT `let`. This is the one case where var is
// correct and let is a bug.
//
// `let` is block-scoped and lives in the Temporal Dead Zone until its
// declaration executes: touching it before then throws
// `ReferenceError: Cannot access '_registry' before initialization`.
// `var` is hoisted and initialized to `undefined`, so the guard below
// simply sees undefined and creates the Map.
//
// That matters because this module imports `$lib/plugins/registrations`
// as a side effect at the bottom of the file, and a bundler is free to
// hoist those plugin registration calls ABOVE this declaration. It did:
// production minified the shop plugin's registerPaymentProvider call
// directly before `let pe;` (this variable), so every admin page threw
// on hydration and rendered "500 Internal Error".
//
// The lazy accessor added after the earlier outage fixed the Map being
// undefined, but not the TDZ on the binding itself — the accessor cannot
// run at all if reaching the variable throws. `var` closes that gap.
//
// eslint-disable-next-line no-var
var _registry: NavRegistry | undefined;
function registry(): NavRegistry {
  if (!_registry) _registry = createNavRegistry();
  return _registry;
}

/**
 * Register a new nav group. Idempotent on id — a second call with the
 * same id updates the title (and `order`, when given; last write wins)
 * but preserves items. Plugins wanting to contribute to an existing
 * core group should use `registerNavItem()` instead.
 */
export function registerNavGroup(group: NavGroup): void {
  registry().registerNavGroup(group);
}

/**
 * Append a nav item to a group. If the group does not exist yet the
 * item is queued and attached when the group is registered, so a
 * plugin that evaluates before core (or before another plugin whose
 * group it targets) is not silently dropped. Queued items land after
 * the group's own items.
 *
 * Duplicate items (same href) are ignored — safe to call at every
 * plugin boot.
 */
export function registerNavItem(groupId: string, item: NavItem): void {
  registry().registerNavItem(groupId, item);
}

/**
 * Snapshot of current nav groups. Called by Sidebar.svelte on each
 * render (Svelte re-runs the derived that reads it whenever
 * dependencies change). Returns groups sorted by `order`, ties in
 * registration order.
 *
 * `enabledPlugins` (#193) is the operator's opt-in set, read from site
 * settings and threaded down through the admin layout's data. Groups
 * and items owned by an OPTIONAL plugin that is not in the set are
 * dropped from the snapshot.
 *
 * ## Why filter here rather than skip registration
 *
 * Registration happens at MODULE LOAD, in both bundles, before any
 * request — it cannot await a D1 read, and making it async would mean
 * the sidebar renders before plugin groups exist (the bug the
 * side-effect import at the bottom of this file exists to prevent).
 * Filtering a fully-populated registry at render time keeps
 * registration synchronous and order-independent, and — crucially —
 * makes SSR and hydration agree: both sides filter the same static
 * registry with the same set, delivered as page data.
 *
 * Omitting the argument returns everything, so callers that genuinely
 * want the installed set (structural tests, the future Plugins page)
 * are unaffected.
 */
export function listNavGroups(
  enabledPlugins?: ReadonlyArray<string> | null,
): ReadonlyArray<NavGroup> {
  return registry().listNavGroups(enabledPlugins);
}

// ─── Core registration ─────────────────────────────────────────
// Core groups + items registered at module load. Their explicit
// `order` is what puts them above plugin groups (default 1000), NOT the
// fact that this code sits above the plugin import: that import is
// hoisted, so plugins may register first.
//
// The groups follow the operator's tasks rather than the code's
// modules (admin redesign, PR1):
//
//   main      Home: dashboard, analytics                   order 10
//   content   Content: articles, pages, media, comments, … order 20
//   shop      Shop (plugin, registers itself)               order 30
//   taxonomy  Site: navigation, blocks, categories, tags, … order 40
//   (plugins) Plugin groups                                 order 1000
//   admin     Administration: users, developer tools, …    order 2000
//
// Group ids are unchanged ("main", "taxonomy", "admin") so a plugin
// that appends with registerNavItem() still lands in a group. Hrefs are
// unchanged too. Settings and Profile stay registered here (the command
// palette lists them), but the sidebar pins them to its footer: Settings
// as the entry above the user menu, Profile inside that menu. See
// isPinnedNavHref() below.

// Both helpers below are hoisted function declarations, not `const`s,
// for the same TDZ reason as `var _registry`: the shop plugin imports
// this module and may evaluate before this line has run.

/**
 * Hrefs the sidebar renders in its pinned footer instead of in their
 * group. Still part of the registry, so ⌘K finds them.
 */
export function isPinnedNavHref(href: string): boolean {
  return href === "/admin/settings" || href === "/admin/profile";
}

/**
 * The "admin" group (users, content model, integrations, audit…) is not
 * rendered in the sidebar: its items are the cards of the Settings hub,
 * reached from the pinned Settings entry. They stay in the registry, so
 * ⌘K finds them and plugins can still add items to the group.
 */
export function isSettingsHubGroup(groupId: string): boolean {
  return groupId === "admin";
}

/** Settings hub section for an item of the settings-hub group. */
export type SettingsHubSection =
  "people" | "content_model" | "integrations" | "security" | "more";

/**
 * Is `item` the current page? Exact match or an alias wins; otherwise
 * the item counts as a section root (/admin/articles stays lit on
 * /admin/articles/new) unless a more specific item owns the sub-path
 * (Settings vs Credentials at /admin/settings/secrets).
 */
export function isNavItemActive(
  currentPath: string,
  item: Pick<NavItem, "href" | "aliases">,
  allItems: ReadonlyArray<Pick<NavItem, "href">>,
): boolean {
  const roots = [item.href, ...(item.aliases ?? [])];
  for (const root of roots) {
    if (currentPath === root) return true;
  }
  return roots.some(
    (root) =>
      currentPath.startsWith(root + "/") &&
      !allItems.some(
        (it) =>
          it.href !== root &&
          it.href.startsWith(root + "/") &&
          (currentPath === it.href || currentPath.startsWith(it.href + "/")),
      ),
  );
}

/**
 * Mobile tab bar destinations, in priority order. The bar shows the
 * first four the user can see (role and plugin gating already applied
 * by the caller), then "More". With the shop on that is Home · Orders ·
 * Products · Articles; without it Home · Articles · Pages · Media.
 */
function mobileTabCandidates(): ReadonlyArray<string> {
  // A function, not a module-level const: see the TDZ notes on
  // `_registry` — nothing at module scope may be read before this
  // module's body has run.
  return [
    "/admin/dashboard",
    "/admin/shop/orders",
    "/admin/shop/products",
    "/admin/articles",
    "/admin/pages",
    "/admin/media",
  ];
}

export function mobileTabItems(
  visibleItems: ReadonlyArray<NavItem>,
  max = 4,
): NavItem[] {
  const byHref = new Map(visibleItems.map((it) => [it.href as string, it]));
  return mobileTabCandidates()
    .map((href) => byHref.get(href))
    .filter((it): it is NavItem => it !== undefined)
    .slice(0, max);
}

/**
 * Create shortcuts shown at the top of the phone drawer ("More"). Same
 * role rules as the screens they open; New product needs the shop.
 */
export function quickCreateItems(): ReadonlyArray<NavItem> {
  return [
    {
      href: "/admin/articles/new",
      label: m.cms_quick_new_article,
      icon: FileText,
    },
    {
      href: "/admin/pages/new",
      label: m.admin_quick_new_page,
      icon: FilePlus,
      roles: ["super_admin", "admin", "editor"],
    },
    {
      href: "/admin/shop/products/new",
      label: m.shop_admin_new_product,
      icon: Package,
      roles: ["super_admin", "admin", "editor"],
      plugin: "shop",
    },
  ];
}

/** Order for the Shop plugin group: between Content and Site. */
export function shopGroupOrder(): number {
  return 30;
}

registerNavGroup({
  id: "main",
  title: m.admin_nav_group_home,
  order: 10,
  items: [
    { href: "/admin/dashboard", label: m.cms_dashboard, icon: LayoutDashboard },
    {
      href: "/admin/analytics",
      label: m.cms_analytics,
      icon: TrendingUp,
      roles: ["super_admin", "admin", "editor"],
    },
  ],
});

registerNavGroup({
  id: "content",
  title: m.admin_nav_group_content,
  order: 20,
  items: [
    { href: "/admin/articles", label: m.cms_articles, icon: FileText },
    {
      href: "/admin/pages",
      label: m.cms_pages,
      icon: FilePlus,
      roles: ["super_admin", "admin", "editor"],
    },
    { href: "/admin/media", label: m.cms_media, icon: ImageIcon },
    {
      href: "/admin/categories",
      label: m.admin_nav_categories_tags,
      icon: Folder,
      aliases: ["/admin/tags"],
    },
    { href: "/admin/tags", label: m.cms_tags, icon: Tag, inSidebar: false },
    {
      href: "/admin/comments",
      label: m.cms_comments,
      icon: MessageSquare,
      roles: ["super_admin", "admin", "editor"],
    },
    {
      href: "/admin/forms",
      label: m.cms_forms,
      icon: Inbox,
      roles: ["super_admin", "admin", "editor"],
    },
  ],
});

registerNavGroup({
  id: "taxonomy",
  title: m.admin_nav_group_site,
  order: 40,
  items: [
    {
      href: "/admin/navigation",
      label: m.cms_navigation,
      icon: MenuIcon,
      roles: ["super_admin", "admin", "editor"],
    },
    {
      href: "/admin/blocks",
      label: m.cms_blocks,
      icon: Puzzle,
      roles: ["super_admin", "admin", "editor"],
    },
    {
      href: "/admin/redirects",
      label: m.cms_redirects,
      icon: Signpost,
      roles: ["super_admin", "admin", "editor"],
    },
    {
      href: "/admin/subscribers",
      label: m.cms_subscribers,
      icon: Mail,
      roles: ["super_admin", "admin"],
    },
  ],
});

// Everything here moves into the Settings hub in a later PR (users,
// content model, developer tools, credentials). Until then the group
// renders collapsed at the bottom of the list, below plugins.
registerNavGroup({
  id: "admin",
  title: m.admin_nav_group_admin,
  order: 2000,
  items: [
    {
      href: "/admin/users",
      label: m.cms_users,
      icon: Users,
      roles: ["super_admin", "admin"],
    },
    {
      // Phase 4 (#68): user-defined content types. Editors see this too
      // (#125): the entry-editing routes beneath the index already admit
      // editors. The index renders read-only for editors; DEFINING a
      // type (a schema change) remains admin-gated at the action level.
      href: "/admin/content",
      label: m.admin_nav_content_types,
      icon: Database,
      roles: ["super_admin", "admin", "editor"],
    },
    {
      // Phase 3 (#88/#130): typed spec/attribute definitions. Editors can
      // view; create/delete actions are admin-gated server-side.
      href: "/admin/specs",
      label: m.admin_nav_specs,
      icon: Ruler,
      roles: ["super_admin", "admin", "editor"],
    },
    {
      href: "/admin/webhooks",
      label: m.cms_webhooks,
      icon: Webhook,
      roles: ["super_admin", "admin"],
    },
    {
      href: "/admin/api-keys",
      label: m.cms_api_keys,
      icon: KeyRound,
      roles: ["super_admin", "admin"],
    },
    {
      // Search synonyms (0050): term groups that widen storefront
      // product and article search. Same gate as site settings.
      href: "/admin/settings/search",
      label: m.admin_synonyms_title,
      icon: Search,
      roles: ["super_admin", "admin"],
    },
    {
      // Secret VALUES are super_admin only; admins see the Connections
      // status page instead.
      href: "/admin/settings/secrets",
      label: m.admin_nav_credentials,
      icon: KeyRound,
      roles: ["super_admin"],
    },
    {
      // One-click engine update (docs/UPDATING.md). super_admin only:
      // Prepare and Publish change the code the site runs.
      href: "/admin/settings/updates",
      label: m.admin_nav_updates,
      icon: CloudDownload,
      roles: ["super_admin"],
    },
    {
      // Connectors phase 1: installed connections (Tonbab, imports) with
      // status, activity and the error inbox.
      href: "/admin/settings/apps",
      label: m.admin_apps_title,
      icon: Blocks,
      roles: ["super_admin", "admin"],
    },
    {
      // #160 Phase E — commerce-network pairing (Tonbab sync). Guide +
      // live status only; the secret VALUES stay on the super_admin
      // Credentials page.
      href: "/admin/settings/connections",
      label: m.cms_connections,
      icon: Plug,
      roles: ["super_admin", "admin"],
    },
    {
      // robots.txt AI-crawler rules and the /agents.md + /llms.txt text.
      href: "/admin/settings/seo",
      label: m.seo_settings_title,
      icon: Bot,
      roles: ["super_admin", "admin"],
    },
    {
      href: "/admin/audit",
      label: m.cms_audit,
      icon: ScrollText,
      roles: ["super_admin", "admin"],
    },
    {
      // PDPA consent v2: consent records, policy version, data-subject
      // requests.
      href: "/admin/privacy",
      label: m.cms_privacy,
      icon: ShieldCheck,
      roles: ["super_admin", "admin"],
    },
    {
      // Consent-gated marketing pixels + server-side conversions.
      href: "/admin/settings/pixels",
      label: m.admin_pixels_title,
      icon: Radar,
      roles: ["super_admin", "admin"],
    },
    // Pinned to the sidebar footer (isPinnedNavHref); listed for ⌘K.
    {
      href: "/admin/settings",
      label: m.cms_settings,
      icon: Settings,
      roles: ["super_admin", "admin"],
    },
    {
      // Self-service profile + password change. Deliberately has NO
      // `roles` restriction: every staff role must be able to change its
      // own password, and an author cannot reach /admin/users at all.
      href: "/admin/profile",
      label: m.cms_profile,
      icon: UserCircle,
    },
  ],
});

/**
 * @deprecated Use `listNavGroups()` — the direct array export captured
 * groups at module load time and missed plugin registrations that
 * happened after import. Kept as a live getter (Proxy) so old imports
 * still work and always see the current set.
 */
export const navGroups = new Proxy([] as NavGroup[], {
  get(_t, prop, receiver) {
    return Reflect.get(listNavGroups(), prop, receiver);
  },
  has(_t, prop) {
    return Reflect.has(listNavGroups(), prop);
  },
  ownKeys(_t) {
    return Reflect.ownKeys(listNavGroups());
  },
  getOwnPropertyDescriptor(_t, prop) {
    return Object.getOwnPropertyDescriptor(listNavGroups(), prop);
  },
});

// ─── Plugin side-effect imports ─────────────────────────────────
// ES imports are hoisted, so this can run BEFORE the core
// registrations above despite its position; `order` and the pending
// queue in createNavRegistry() make that harmless. This import runs in BOTH client + server bundles because sidebar-nav.ts
// is imported by Sidebar.svelte (a browser component) — which was the
// original bug fix: plugin registrations that only ran server-side
// vanished after client hydration.
/**
 * Settings hub section for an item of the settings-hub group. Below the
 * core registration so the registry entries stay the first mention of
 * each href in this file. Hoisted, so callable from anywhere.
 */
export function settingsHubSection(href: string): SettingsHubSection {
  if (href === "/admin/users") return "people";
  if (href === "/admin/content" || href === "/admin/specs") {
    return "content_model";
  }
  if (
    href === "/admin/webhooks" ||
    href === "/admin/api-keys" ||
    href.startsWith("/admin/settings/")
  ) {
    return "integrations";
  }
  if (href === "/admin/audit" || href === "/admin/privacy") return "security";
  return "more";
}

import "$lib/plugins/registrations";
