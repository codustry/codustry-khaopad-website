<script lang="ts">
  /**
   * Default storefront header — Step 2 of the theme/engine split (#174).
   *
   * Extracted verbatim from `(www)/+layout.svelte` so a deployment can
   * replace the whole thing without touching the layout, which also carries
   * SEO, consent, analytics and the theme-token plumbing every site wants.
   *
   * Before this, `(www)/+layout.svelte` was the single worst merge conflict in
   * the project: 86 lines upstream, 585 in a real fork, diverging in opposite
   * directions every release. Upstream's version is right *as a demo*; a
   * deployment's is right *as a storefront*. Neither is a better
   * implementation of one artefact, so no merge resolution was ever correct.
   *
   * Everything here is presentation. It reads from `data` and renders; it owns
   * no commerce logic, so replacing it cannot break cart, checkout or pricing.
   * That boundary is the point: chrome is deployment-owned, commerce is not.
   */
  import * as m from "$lib/paraglide/messages";
  import { afterNavigate } from "$app/navigation";
  import { localePath, toLocale, SUPPORTED_LOCALES } from "$lib/i18n";
  import { shopImageSources } from "$lib/shop/image";
  import { page } from "$app/state";
  import HeaderSearch from "$lib/components/www/HeaderSearch.svelte";
  import { builtInHeaderLinks, headerNavItems } from "$lib/components/www/header-nav";
  import { Menu, ShoppingCart, User, X } from "@lucide/svelte";

  type NavItem = { id: string; href: string; label: string };

  let {
    locale,
    siteName,
    logoMediaId = null,
    primaryNav = [],
    hasCareers = false,
    hasShop = true,
    cartItemCount = 0,
    alternateHref,
  }: {
    locale: string;
    siteName: string;
    logoMediaId?: string | null;
    primaryNav?: readonly NavItem[];
    hasCareers?: boolean;
    hasShop?: boolean;
    cartItemCount?: number;
    alternateHref: string;
  } = $props();

  const loc = $derived(toLocale(locale));

  // v5.1 SF-05: built-in Blog / Shop / Careers only when the CMS menu
  // does not already link there. Shop only while the shop plugin is on;
  // the CMS menu itself is the operator's and is never filtered (a site
  // may have its own, non-shop page at /products).
  const navItems = $derived(
    headerNavItems(
      primaryNav,
      builtInHeaderLinks({
        href: (path) => localePath(loc, path),
        labels: { blog: m.nav_blog(), shop: m.nav_shop(), careers: m.careers_nav() },
        hasShop,
        hasCareers,
      }),
      SUPPORTED_LOCALES,
    ),
  );

  // v5.1 SF-19: the logo renders at 32px; with transforms on, ask for a
  // small rendition instead of the original upload.
  const logo = $derived(
    logoMediaId
      ? shopImageSources(logoMediaId, {
          transforms: page.data?.imageTransforms === true,
          widths: [64, 128],
          fallbackWidth: 64,
        })
      : null,
  );

  // Phones: one compact row (menu, name, account, cart) and a menu panel,
  // instead of five wrapped rows of links (181px of a 812px screen).
  let menuOpen = $state(false);
  afterNavigate(() => {
    menuOpen = false;
  });
</script>

<svelte:window
  onkeydown={(e) => {
    if (e.key === "Escape" && menuOpen) menuOpen = false;
  }}
/>

<header class="border-b border-border">
  <div class="container mx-auto flex items-center gap-2 px-4 py-2 lg:gap-4 lg:py-4">
    <button
      type="button"
      class="-ml-2 inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-md hover:bg-muted lg:hidden"
      aria-expanded={menuOpen}
      aria-controls="site-menu"
      aria-label={menuOpen ? m.nav_close_menu() : m.nav_open_menu()}
      onclick={() => (menuOpen = !menuOpen)}
    >
      {#if menuOpen}
        <X class="h-5 w-5" aria-hidden="true" />
      {:else}
        <Menu class="h-5 w-5" aria-hidden="true" />
      {/if}
    </button>
    <a
      href="/"
      class="flex min-h-11 min-w-0 flex-1 items-center gap-2 font-bold leading-tight lg:flex-none lg:text-xl"
    >
      {#if logo}
        <img
          src={logo.src}
          srcset={logo.srcset}
          sizes={logo.srcset ? "32px" : undefined}
          alt=""
          class="h-8 w-8 shrink-0 object-contain"
          width="32"
          height="32"
        />
      {/if}
      <span class="line-clamp-2 min-w-0">{siteName}</span></a
    >
    <nav
      class="hidden flex-1 flex-wrap items-center justify-end gap-x-4 gap-y-2 text-sm lg:flex"
      aria-label={m.nav_primary()}
    >
      {#each navItems as item (item.id)}
        <a href={item.href} class="inline-flex min-h-11 items-center hover:text-primary">{item.label}</a>
      {/each}
      <HeaderSearch locale={loc} suggest={hasShop} />
    </nav>
    <div class="flex shrink-0 items-center">
      {#if hasShop}
        <a
          href={localePath(loc, "/account")}
          class="inline-flex min-h-11 min-w-11 items-center justify-center hover:text-primary"
          aria-label={m.nav_account()}
          title={m.nav_account()}
        >
          <User class="h-5 w-5" aria-hidden="true" />
        </a>
        <!-- Persistent cart entry point. Before this, the only route to
             the cart was a transient "View cart" link beside add-to-cart
             that vanished on the next navigation. -->
        <a
          href={localePath(loc, "/cart")}
          class="relative inline-flex min-h-11 min-w-11 items-center justify-center hover:text-primary"
          aria-label={cartItemCount === 0
            ? m.nav_cart()
            : cartItemCount === 1
              ? m.nav_cart_count_one()
              : m.nav_cart_count({ count: cartItemCount })}
          title={m.nav_cart()}
        >
          <ShoppingCart class="h-5 w-5" aria-hidden="true" />
          {#if cartItemCount > 0}
            <span
              class="absolute right-0.5 top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-medium leading-none text-primary-foreground tabular-nums"
              aria-hidden="true"
            >
              {cartItemCount > 99 ? "99+" : cartItemCount}
            </span>
          {/if}
        </a>
      {/if}
      <a
        href={alternateHref}
        data-sveltekit-reload
        class="ml-2 hidden min-h-9 items-center rounded border border-border px-3 text-xs hover:bg-muted lg:inline-flex"
      >
        {m.lang_switch()}
      </a>
    </div>
  </div>
  {#if menuOpen}
    <div id="site-menu" class="border-t border-border lg:hidden">
      <div class="container mx-auto space-y-3 px-4 py-3">
        <HeaderSearch locale={loc} variant="block" suggest={hasShop} />
        <nav aria-label={m.nav_primary()}>
          <ul class="divide-y divide-border">
            {#each navItems as item (item.id)}
              <li>
                <a href={item.href} class="flex min-h-11 items-center text-base hover:text-primary"
                  >{item.label}</a
                >
              </li>
            {/each}
          </ul>
        </nav>
        <a
          href={alternateHref}
          data-sveltekit-reload
          class="inline-flex min-h-11 items-center rounded border border-border px-4 text-sm hover:bg-muted"
        >
          {m.lang_switch()}
        </a>
      </div>
    </div>
  {/if}
</header>
