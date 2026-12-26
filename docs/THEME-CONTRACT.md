# The Engine↔Theme Contract

**Version: 1.3.0** (`THEME_CONTRACT_VERSION` in `src/lib/theme-contract.ts` — that constant, not this file, is authoritative)

Khao Pad splits every install into two layers:

- the **engine** — routes, loads, commerce, auth, i18n plumbing, SEO. Upstream ships fixes here and every deployment receives them by merging.
- the **theme** — the deployment-owned look: chrome, homepage body, checkout field additions, head fragment, design tokens. A deployment owns these outright and upstream never touches them.

This document names exactly what sits on the theme side of that line. Everything listed here is a **promise**: it keeps existing and keeps its shape for as long as the MAJOR of the contract version holds. The promise is CI-enforced by `scripts/contract-guard.mjs` (see [Enforcement](#enforcement)).

The measured history behind each seam lives in the source files' own comments and in [#174](https://github.com/codustry/khaopad/issues/174); this file is the _what_, those are the _why_.

## Versioning rules

| Change                                | Bump      | Examples                                                                                          |
| ------------------------------------- | --------- | ------------------------------------------------------------------------------------------------- |
| Surface removed, renamed, or reshaped | **MAJOR** | dropping a chrome slot, renaming a props field, deleting a message key, removing a shop component |
| Surface added                         | **MINOR** | a new slot, a new optional props field, new message keys, a new building block                    |
| Documentation only                    | **PATCH** | clarifying this file                                                                              |

A MAJOR bump means every registered theme must be re-checked against the new surface. The guard makes this impossible to do by accident: a removal fails CI until `THEME_CONTRACT_VERSION` changes and the baseline is regenerated **in the same commit**.

## The contract surface

### 1. Chrome registry — `$lib/components/www/chrome.ts`

`setChrome({...})` called at module load from the registrations entry point. Slots:

| Slot     | Props type        | Replaces                                                  |
| -------- | ----------------- | --------------------------------------------------------- |
| `header` | `SiteHeaderProps` | the storefront header                                     |
| `footer` | `SiteFooterProps` | the storefront footer                                     |
| `home`   | `HomePageProps`   | the homepage body (route, load and SEO stay engine-owned) |

The props types' field lists are part of the contract (guard-pinned). Partial registration is supported — override one slot, keep the defaults for the rest.

Not overridable, deliberately: SEO tags, the cookie banner, the analytics beacon, the theme-token style. A theme cannot accidentally drop consent handling or canonical URLs.

A replacement footer should keep a way to reopen the consent choices (withdrawing must be as easy as consenting). Any element with `data-consent-manage` opens the engine's consent sheet, and so does a link to `#privacy-settings`; the default footer renders `<a href="#privacy-settings" data-consent-manage="footer">`. This is markup only, not a props change.

#### Navigation menus — `primaryNav` / `footerNav` (since 1.3.0)

The layout resolves the CMS `primary` and `footer` menus (`/admin/navigation`) into `ChromeNavItem[]` before a header or footer sees them, so a theme only renders `href` and `label`.

- **Custom links are locale-prefixed for you.** One navigation row serves every locale, so editors store a bare site path (`/products`) and the engine renders `/{locale}/products`. Unchanged: absolute URLs (`https:`, `mailto:`, `tel:`), `#fragment` / `?query` links, paths that already start with a supported locale (`/th/about`), engine paths outside `/[locale]/` (`/api/…`, `/admin/…`, `/feeds/…`) and file-like paths (`/sitemap.xml`, `/files/a.pdf`). Page, article, category and tag items were already localized.
- **Keep a code fallback.** An empty array means either "no items yet / emptied by an editor" or "the menu failed to load" (the error is logged as `[navigation] …`); the props cannot tell them apart. A custom header or footer must render its own menu in that case, or the site loses its navigation. Use `resolveNav` from `$lib/components/www/chrome`: the CMS menu wins when it has items, otherwise the fallback.
- **Replace, never merge.** Rendering CMS items after hardcoded links lets an editor add a link but never rename, reorder or remove the existing ones.

```svelte
<script lang="ts">
  import { resolveNav, type SiteHeaderProps } from "$lib/components/www/chrome";
  let props: SiteHeaderProps = $props();
  const FALLBACK = [
    { id: "products", href: `/${props.locale}/products`, label: "Products" },
    { id: "blog", href: `/${props.locale}/blog`, label: "Blog" },
  ];
  const nav = $derived(resolveNav(props.primaryNav, FALLBACK));
</script>
{#each nav as item (item.id)}<a href={item.href}>{item.label}</a>{/each}
```

To hand the menu to editors without a visible change on the day it lands, seed the CMS menu with exactly the fallback links (bare paths for custom items) so the first edit is a real edit.

#### Shop switch — `hasShop` (engine 5.1, additive)

`SiteHeaderProps.hasShop` is `false` while the optional shop plugin is switched off (Admin → Settings → Features). The engine's shop routes then answer 404, so a header should render no Shop link, cart or account icon. Optional: absent means `true`, so headers written before it keep working (they just keep showing their shop links). Never hide an operator's CMS menu items on this flag: a site may have its own, non-shop page at `/products`.

#### Home data loader — `$lib/server/home-loader.ts` (since 1.1.0)

`setChrome({ home })` replaces the homepage _markup_; `setHomeLoader(fn)` supplies its _data_, so a CMS-driven home (hero slides, logo walls, sections from a registry `single`) is server-rendered without editing the engine route.

```ts
type HomeLoaderContext = {
  locale: string;
  url: URL;
  platform: App.Platform | undefined;
  locals: App.Locals; // locals.content = engine content provider
  cookies: Cookies;
};
type HomeLoader = (
  ctx: HomeLoaderContext,
) => Promise<Record<string, unknown>> | Record<string, unknown>;
```

- **Registration is server-only.** The loader reads the CMS, which is server code, so it cannot be registered from `registrations.ts` (that file is in the client bundle). Create `src/lib/deployment/home-loader.server.ts` and call `setHomeLoader` there; the engine loads it automatically (`$lib/server/deployment-entry`). Only the loader's _return value_ reaches the client, as page data.
- **Namespaced.** The result appears as `data.deployment` on `HomePageProps`. It can never overwrite engine keys (`locale`, `seo`, `hero`, …). SEO stays engine-owned.
- **Failure degrades, not 500s.** If the loader throws or rejects, the error is logged (`[home-loader] …`) and `data.deployment` is `null`; the page still renders. A home component must handle `null` (fall back to static copy).
- **No loader registered:** the `deployment` key is absent and the load's shape is unchanged.

```ts
// src/lib/deployment/home-loader.server.ts
import { setHomeLoader } from "$lib/server/home-loader";
import { createRegistryQuery } from "$lib/server/content/registry";

setHomeLoader(async ({ platform, locale }) => {
  const registry = createRegistryQuery(platform!.env);
  const home = await registry.findCached("home_page", { locale }); // your single
  return { home };
});
```

```svelte
<!-- src/lib/deployment/Home.svelte, registered via setChrome({ home: Home }) -->
<script lang="ts">
  import type { HomePageProps } from "$lib/components/www/chrome";
  let { data }: HomePageProps = $props();
  const home = $derived((data.deployment as { home?: { slides?: unknown[] } } | null)?.home);
</script>
{#if home}...{:else}<!-- static fallback -->{/if}
```

(Adjust the `findCached` arguments to your registry's actual signature.)

#### Home SEO overrides — reserved `seoOverrides` key (since 1.2.0)

The engine home `seo` is engine-owned, but a CMS-driven home usually needs its own meta description / OG image. The home loader may return a reserved key `seoOverrides` (`Partial<Pick<PageSeo, "title" | "description" | "image" | "ogType" | "jsonLd">>`). It is stripped from `data.deployment` and merged over the engine seo:

- `title`, `description`, `image`: a non-empty string replaces the engine value; empty / non-string is ignored.
- `ogType`: one of `website | article | product`.
- `jsonLd`: **appended** after the engine's WebSite entry.
- `canonical`, `alternates`, `locale`, `robots` and any other key are ignored — a deployment cannot break hreflang/canonical.
- A throwing loader yields no overrides (engine seo unchanged). No `seoOverrides`: unchanged.

```ts
setHomeLoader(async ({ platform, locale }) => {
  const home = await loadHome(platform!.env, locale);
  return {
    home,
    seoOverrides: { description: home.metaDescription, image: home.ogImage },
  };
});
```

#### Sitemap source — `$lib/server/sitemap-source.ts` (since 1.2.0)

`setSitemapSource(fn)` appends deployment-owned URLs (e.g. `/{locale}/brands/[slug]`) to each per-locale child sitemap `/sitemap-{locale}.xml` (the `/sitemap.xml` index is unchanged).

```ts
type SitemapSourceEntry = {
  path: string; // site-relative, starts with "/"
  lastmod?: string;
  changefreq?:
    "always" | "hourly" | "daily" | "weekly" | "monthly" | "yearly" | "never";
  priority?: number;
  alternates?: Partial<Record<Locale, string>>; // locale -> path or absolute URL; emitted as xhtml:link hreflang
};
type SitemapSourceContext = {
  locale: Locale;
  origin: string;
  platform: App.Platform | undefined;
  locals: App.Locals;
};
type SitemapSource = (
  ctx: SitemapSourceContext,
) => Promise<SitemapSourceEntry[]> | SitemapSourceEntry[];
```

- Register from `src/lib/deployment/sitemap-source.server.ts` (auto-loaded by `$lib/server/deployment-entry`), server-only like the home loader.
- Called once per child-sitemap request with that locale. URLs are made absolute from `origin` (honours `PUBLIC_SITE_URL`); the route's existing `Cache-Control` applies.
- A throwing source (or non-array result) is logged (`[sitemap-source] …`) and contributes nothing; the engine sitemap is still served. Entries with a non-`/` path are dropped.
- No source registered: output is unchanged.

```ts
// src/lib/deployment/sitemap-source.server.ts
import { setSitemapSource } from "$lib/server/sitemap-source";

setSitemapSource(async ({ locale, platform }) => {
  const brands = await listBrands(platform!.env); // your registry collection
  return brands.map((b) => ({
    path: `/${locale}/brands/${b.slug}`,
    lastmod: b.updatedAt,
    alternates: { en: `/en/brands/${b.slug}`, th: `/th/brands/${b.slug}` },
  }));
});
```

#### Error page brand (since 1.2.0)

The `(www)` error page `<title>` now uses the operator's `siteName` setting (from layout `siteSettings`), falling back to the Paraglide `site_name` when unset or when layout data is unavailable.

### 2. Checkout slots — `$plugins/shop/checkout-extensions.ts`

`registerCheckoutSlots({...})`. Slots: `beforeContact`, `afterAddress`, `beforePayment`. Each component receives `CheckoutSlotProps` and may contribute a `billingAddress` (the guard pins its field list, including the tax-entity fields `entityName` / `taxId` / `branchCode`) and block submission via `setValidity`. Slots cannot touch line items, prices, totals, or the payment call.

### 3. Registration entry point — `$lib/plugins/registrations`

The one module guaranteed to load in **both** the server and the storefront client bundle. All `setChrome` / `registerCheckoutSlots` calls must run at module-load time from here (directly or via an import). Registering anywhere only the server loads produces SSR-paints-then-hydration-snaps-back — the failure mode is documented in `chrome.ts`.

### 4. Head fragment — `src/app.head.html`

A deployment-owned HTML fragment injected verbatim into `<head>` on every page (fonts, meta, verification tags). Inline `<script>` is unsupported (CSP nonces are substituted before injection — see `$lib/server/app-head.ts`).

### 5. Theme tokens — operator config, not code

Set in `/admin/settings`, validated server-side and again at render: `themePrimaryColor`, `themeBackgroundColor`, `themeForegroundColor`, `themeAccentColor`, `themeRadius`, `themeFontDisplay`, `themeLogoMediaId`. Emitted as CSS custom properties in an SSR-first inline style; unset tokens emit nothing.

### 6. Building blocks — `$lib/components/shop/*` and `$lib/components/www/*`

A custom home or chrome may import these (`ProductCard`, `HeaderSearch`, …) instead of rebuilding them. Their existence and names are guard-pinned; their props follow the same versioning rules as the slot props.

### 7. Paraglide message keys — `messages/en.json`

Deployment components call `m.key_name()` like engine code does. Policy: **a key, once shipped, is never removed or renamed within a MAJOR** — `en` is the reference locale and its key set is guard-pinned (all 826 and counting). Adding keys is MINOR. A key whose English _wording_ changes is a normal content edit, not a contract event.

### 8. Fork-side files

`README.md`, `wrangler.toml`, and everything under `src/lib/deployment/` (by convention) are deployment-owned: upstream never ships meaningful changes to them, and on merge conflict the deployment side wins. The engine repo keeps placeholder Cloudflare IDs in `wrangler.toml` for exactly this reason.

## Route precedence (add/add rule)

The engine owns every route it ships and reserves the right to add routes in future releases under its existing top-level namespaces: `/[locale]/…` public pages (`blog`, `products`, `collections`, `cart`, `checkout`, `account`, `search`, `careers`, `privacy-policy`), `/admin/*`, and `/api/*`.

A deployment adding its own routes must place them where upstream will not land: pick a distinct prefix (e.g. `/[locale]/x/…` or a brand-specific path). If an add/add collision still happens — the deployment created a route and a later engine release ships the same path — **the engine's route wins** and the deployment renames its own. That rule is what keeps `git merge upstream/main` mechanical; the alternative (deployment wins) would silently mask new engine features.

Optional-plugin gates follow the same file boundary. The shop storefront is switched off by a call at the top of each engine shop file (`await requireShopEnabled(locals)`, engine 5.1), never by a URL prefix or a layout above `/[locale]/products`, so a deployment that has already replaced one of those files with its own page keeps that page whether the shop plugin is on or off.

## Enforcement

`pnpm run guard:contract` (CI runs it next to `guard:css`):

- `theme-contract.baseline.json` is the **floor** — every item in it must still exist in the sources. Additions pass and are reported; this is what makes MINOR changes frictionless.
- Any missing item fails the build with the item named.
- To make an intentional MAJOR change: bump `THEME_CONTRACT_VERSION`, run `node scripts/contract-guard.mjs --update`, and commit both together with the code change — the version bump, the baseline diff, and the removal all appear in one reviewable commit.
- The guard also fails when the version constant and the baseline's recorded version disagree, so the baseline cannot be regenerated while quietly leaving the version untouched.

At each release, regenerate the baseline (`--update`) so the floor rises to match everything shipped since — additions become promises at release time, not at merge time.
