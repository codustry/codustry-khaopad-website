<script lang="ts">
  /**
   * Default storefront footer — Step 2 of the theme/engine split (#174).
   *
   * Companion to SiteHeader.svelte; see that file for the reasoning. Pure
   * presentation, replaceable wholesale by a deployment via the layout's
   * `footer` snippet prop.
   *
   * v5.1 SF-06: the copyright line names the site, not the engine.
   */
  import * as m from "$lib/paraglide/messages";

  type NavItem = { id: string; href: string; label: string };

  let {
    footerNav = [],
    siteName = "",
  }: {
    footerNav?: readonly NavItem[];
    siteName?: string;
  } = $props();

  const year = new Date().getFullYear().toString();
</script>

<footer class="border-t border-border py-8 text-sm text-muted-foreground">
  <div
    class="container mx-auto px-4 flex flex-col sm:flex-row items-center justify-between gap-3"
  >
    <p>
      {siteName
        ? m.footer_copyright_site({ year, name: siteName })
        : m.footer_copyright({ year })}
    </p>
    <nav class="flex flex-wrap justify-center gap-x-4">
      {#each footerNav as item (item.id)}
        <a href={item.href} class="inline-flex min-h-11 items-center hover:text-foreground"
          >{item.label}</a
        >
      {/each}
      <!-- PDPA: withdrawing consent must be as easy as giving it. The
           layout opens the consent sheet for any [data-consent-manage]. -->
      <a
        href="#privacy-settings"
        data-consent-manage="footer"
        class="inline-flex min-h-11 items-center hover:text-foreground"
        >{m.consent_footer_link()}</a
      >
    </nav>
  </div>
</footer>
