import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

/**
 * Guards the extracted admin design system against the drift it was
 * created to end.
 *
 * The admin had 45 pages and no shared components, so every page
 * reinvented headers, padding, tables and buttons. The measurable
 * consequences were: two competing h1 weights, five padding scales, six
 * max-widths, and — the one that actually hurt users — 33 of 33 buttons
 * on the article editor with no focus ring, because 23 pages bypassed
 * the `Button` component that defines one correctly.
 *
 * These assertions are structural rather than visual. They cannot prove
 * the admin looks good; they prove the specific regressions that
 * produced the mess cannot silently return.
 */
const ADMIN_ROUTES = new URL("../../../routes/(admin)/admin", import.meta.url)
  .pathname;
const COMPONENTS = new URL(".", import.meta.url).pathname;

/**
 * Pages that render outside the admin shell and own their full-bleed layout.
 *
 * All of these are reached WITHOUT a session, so there is no sidebar to sit
 * beside and no PageShell to sit inside — they are the pages you see before
 * (or instead of) getting into the admin. The password-reset pair joins them
 * for the same reason: they exist precisely for someone who cannot sign in.
 */
const UNSHELLED = [
  "login",
  "signup",
  "invite",
  "forgot-password",
  "reset-password",
];

function adminPages(dir = ADMIN_ROUTES, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) adminPages(full, acc);
    else if (entry.name === "+page.svelte") acc.push(full);
  }
  return acc;
}

const pages = adminPages();
const shelled = pages.filter(
  (p) => !UNSHELLED.some((u) => p.includes(`/admin/${u}`)),
);
const read = (p: string) => readFileSync(p, "utf8");
const rel = (p: string) => p.slice(p.indexOf("/admin/"));

describe("admin design system", () => {
  it("finds the admin pages it claims to guard", () => {
    // A glob that silently matches nothing would make every assertion
    // below vacuously true.
    expect(pages.length).toBeGreaterThan(30);
    expect(shelled.length).toBeGreaterThan(30);
  });

  it("keeps `form` a fixed reading measure, and lets layout widths scale (#195)", () => {
    // A downstream measured 384px (23%) dead space at 1920px on `wide`
    // pages and 640px (38%) on `default`; 19 data-table pages scrolled
    // horizontally inside a container short of the window. The two
    // LAYOUT widths must therefore not be fixed pixel caps.
    const shell = readFileSync(
      join(process.cwd(), "src/lib/components/admin/PageShell.svelte"),
      "utf8",
    );
    expect(shell).toMatch(/form:\s*"max-w-2xl"|form:\s*'max-w-2xl'/);
    expect(shell).not.toMatch(/wide:\s*['"]max-w-7xl['"]/);
    expect(shell).not.toMatch(/default:\s*['"]max-w-5xl['"]/);
    // …and the left-anchor decision this fix must NOT undo: centering
    // put a ~500px gap between sidebar and content (see the file's own
    // comment). The container's class list must stay un-centered — the
    // prose above legitimately mentions mx-auto, so assert on the cn()
    // call rather than the whole file.
    const container = shell.slice(shell.indexOf("<div class={cn("));
    expect(container).not.toMatch(/mx-auto/);
  });

  it("routes every page through PageShell (directly or via <Page>)", () => {
    // `Page` renders PageShell + PageHeader itself (admin redesign PR1);
    // `TaxonomyIndex` renders `Page` for categories and tags (PR2);
    // `ProductForm` renders it for the new and edit product pages.
    const missing = shelled
      .filter(
        (p) =>
          !/PageShell|<Page[\s>]|<TaxonomyIndex[\s>]|<ProductForm[\s>]/.test(
            read(p),
          ),
      )
      .map(rel);
    expect(missing).toEqual([]);
  });

  it("no page hand-rolls its own <h1>", () => {
    // 41 pages did, in two competing weights. PageHeader settles it.
    const offenders = shelled.filter((p) => /<h1[\s>]/.test(read(p))).map(rel);
    expect(offenders).toEqual([]);
  });

  it("no page inlines bg-primary on a clickable instead of using <Button>", () => {
    // This is the focus-ring accessibility failure at its source: an
    // inline `bg-primary` link is a button that looks right and is
    // invisible to keyboard users.
    //
    // Scoped to <a> and <button> openings. `bg-primary` on a chart bar
    // or a progress fill is a legitimate use of the token — flagging
    // those would push authors to suppress the rule rather than fix it.
    const CLICKABLE_PRIMARY = /<(a|button)\b[^>]*class="[^"]*\bbg-primary\b/s;
    const offenders = shelled
      .filter((p) => CLICKABLE_PRIMARY.test(read(p)))
      .map(rel);
    expect(offenders).toEqual([]);
  });

  it("never clips a table with overflow-hidden", () => {
    // `overflow-hidden` on a table wrapper clips instead of scrolling on
    // mobile — the defect that had to be fixed in 13 files in v3.8.0
    // because no shared table component existed to fix it in once.
    const offenders = pages
      .filter((p) => {
        const src = read(p);
        return (
          src.includes("<table") && /overflow-hidden[^"]*">\s*<table/.test(src)
        );
      })
      .map(rel);
    expect(offenders).toEqual([]);
  });

  it("uses semantic color tokens so dark mode works", () => {
    // Literal light-mode colors don't invert: `bg-white` stays white on
    // a dark background, and text on it becomes unreadable. Paired
    // `dark:` variants are fine, so only unpaired literals are flagged.
    const BARE_LIGHT =
      /class="[^"]*\b(bg-white|bg-gray-50|bg-neutral-50|text-black)\b(?![^"]*\bdark:)/;
    const offenders = shelled.filter((p) => BARE_LIGHT.test(read(p))).map(rel);
    expect(offenders).toEqual([]);
  });
});

// ─── Admin redesign PR1: tokens, type floor, status labels, confirms ──

/** Every admin component and route file (svelte + ts), for text rules. */
function adminSources(): string[] {
  const acc: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.svelte$/.test(entry.name)) acc.push(full);
    }
  };
  walk(ADMIN_ROUTES);
  walk(COMPONENTS);
  return acc;
}

describe("document titles", () => {
  it("every admin page sets a <title> (axe document-title)", () => {
    // Without one the browser tab shows the URL, and screen readers
    // announce nothing on navigation. Every shop page shipped without.
    const offenders = pages
      .filter(
        (p) =>
          !/<svelte:head>[\s\S]*?<title>[\s\S]*?<\/title>[\s\S]*?<\/svelte:head>/.test(
            read(p),
          ),
      )
      .map(rel);
    expect(offenders).toEqual([]);
  });
});

describe("admin type floor", () => {
  it("never sets text below 12px", () => {
    // 10px Thai loses its tone marks (AUDIT S9); 12px is the admin floor.
    const offenders = adminSources()
      .filter((p) => /text-\[(?:[0-9]|1[01])px\]/.test(read(p)))
      .map(rel);
    expect(offenders).toEqual([]);
  });
});

describe("admin surface tokens", () => {
  const css = readFileSync(
    new URL("../../../app.css", import.meta.url).pathname,
    "utf8",
  );
  const layout = readFileSync(join(ADMIN_ROUTES, "+layout.svelte"), "utf8");

  it("scopes the admin palette to [data-surface=admin], light and dark", () => {
    expect(css).toMatch(/\[data-surface="admin"\]\s*\{/);
    expect(css).toMatch(/\.dark \[data-surface="admin"\]\s*\{/);
  });

  it("sets its own font, background and colour so deployment CSS cannot leak in", () => {
    // app.head.html (deployment-owned) is shared by both surfaces, so a
    // storefront stylesheet's `body { … }` reaches the admin unless the
    // admin root sets these itself.
    const block = css.slice(css.indexOf('[data-surface="admin"] {'));
    const body = block.slice(0, block.indexOf("\n  }\n"));
    expect(body).toMatch(/font-family:\s*var\(--font-sans\)/);
    expect(body).toMatch(/background-color:\s*var\(--color-background\)/);
    expect(body).toMatch(/color:\s*var\(--color-foreground\)/);
    expect(body).toMatch(/--radius:/);
  });

  it("leaves @theme (the storefront's values) to the storefront", () => {
    // Admin values must live only under [data-surface="admin"]; the
    // @theme block is what (www) and operator theme tokens build on.
    const theme = css.slice(css.indexOf("@theme {"), css.indexOf("\n}\n"));
    expect(theme).not.toMatch(/admin/);
    expect(theme).toMatch(/--color-background: oklch\(1 0 0\);/);
  });

  it("wraps both layout branches in the admin surface", () => {
    expect(layout.match(/<div data-surface="admin"/g)?.length).toBe(2);
  });

  it("keeps Thai free of tracking and uppercase in the admin", () => {
    expect(css).toMatch(/\[data-surface="admin"\]:lang\(th\) \.uppercase/);
    expect(css).toMatch(/letter-spacing:\s*normal/);
  });
});

/**
 * Route files still printing a status without the status map. Only
 * ever shrinks: each per-screen PR moves its screens onto `domain=`.
 */
const RAW_STATUS_ALLOWED = new Set([
  "/admin/comments/+page.svelte",
  "/admin/content/[collection]/[id]/+page.svelte",
  "/admin/content/[collection]/+page.svelte",
  "/admin/forms/[id]/+page.svelte",
  "/admin/forms/+page.svelte",
  "/admin/settings/connections/+page.svelte",
  "/admin/settings/secrets/+page.svelte",
  "/admin/subscribers/+page.svelte",
  "/admin/webhooks/+page.svelte",
]);

describe("status labels", () => {
  it("StatusBadge in a route resolves its label (domain= or label=)", () => {
    // A bare <StatusBadge status={x} /> prints the database value
    // ("active", "paid"): the inconsistency AUDIT X7 documents.
    const offenders = pages
      .concat(adminSources().filter((p) => !p.endsWith("+page.svelte")))
      .filter((p) => p.includes("/routes/"))
      .filter((p) => !RAW_STATUS_ALLOWED.has(rel(p)))
      .filter((p) => {
        const tags = read(p).match(/<StatusBadge\b[^>]*>/g) ?? [];
        return tags.some((t) => !/\b(domain|label)=/.test(t));
      })
      .map(rel);
    expect(offenders).toEqual([]);
  });
});

/**
 * Route files still calling window.confirm(). Only ever shrinks; the
 * per-screen PRs move each onto confirmAction() / ConfirmDialog.
 */
const CONFIRM_ALLOWED = new Set([
  "/admin/api-keys/+page.svelte",
  "/admin/articles/[id]/history/[versionId]/+page.svelte",
  "/admin/blocks/+page.svelte",
  "/admin/comments/+page.svelte",
  "/admin/forms/[id]/+page.svelte",
  "/admin/navigation/+page.svelte",
  "/admin/shop/collections/[id]/+page.svelte",
  "/admin/shop/orders/[id]/+page.svelte",
  "/admin/subscribers/+page.svelte",
  "/admin/users/+page.svelte",
  "/admin/webhooks/+page.svelte",
]);

describe("confirmations", () => {
  it("routes use confirmAction()/ConfirmDialog, not window.confirm()", () => {
    const offenders = adminSources()
      .filter((p) => p.includes("/routes/"))
      .filter((p) => !CONFIRM_ALLOWED.has(rel(p)))
      .filter((p) => /(?<![\w.$])confirm\(/.test(read(p)))
      .map(rel);
    expect(offenders).toEqual([]);
  });

  it("the allow-list holds no file that is already clean", () => {
    // Keeps the list honest: a migrated screen must leave it.
    const stale = [...CONFIRM_ALLOWED].filter((r) => {
      const file = join(ADMIN_ROUTES, r.replace(/^\/admin\//, ""));
      return !/(?<![\w.$])confirm\(/.test(readFileSync(file, "utf8"));
    });
    expect(stale).toEqual([]);
  });
});

describe("barrel export cycle", () => {
  const barrel = readFileSync(join(COMPONENTS, "index.ts"), "utf8");

  it("does not re-export components that import the nav registry", () => {
    // CommandPalette imports `sidebar-nav`, which imports the plugin
    // registrations, whose module-eval `registerNavGroup()` calls run
    // during `sidebar-nav`'s own initialization.
    //
    // Re-exporting it here puts that chain behind every
    // `$lib/components/admin` import, so all 41 admin pages drag it in and
    // the cycle resolves with the function still undefined:
    //
    //   TypeError: registerNavGroup is not a function
    //
    // which 500s every admin route. Same failure class as the `let
    // _registry` TDZ crash reported downstream in #134. It is invisible to
    // `svelte-check` and to the production build — it only appears when a
    // request actually evaluates the graph.
    expect(barrel).not.toMatch(/export .*CommandPalette/);
  });

  it("names the components it does export", () => {
    // Guards the assertion above from passing because the barrel emptied.
    for (const name of [
      "PageShell",
      "PageHeader",
      "DataTable",
      "StatusBadge",
      "Page",
      "Card",
      "ResourceLayout",
      "SettingsLayout",
      "ConfirmDialog",
      "confirmAction",
      "toast",
    ]) {
      expect(barrel).toContain(name);
    }
  });
});

describe("theme", () => {
  const themeSrc = read(join(COMPONENTS, "theme.svelte.ts"));
  const appHtml = readFileSync(
    new URL("../../../app.html", import.meta.url).pathname,
    "utf8",
  );

  it("applies the theme before first paint", () => {
    // Svelte state initialises after hydration — at least one paint too
    // late, so a dark-mode user would see a white flash on every load.
    expect(appHtml).toMatch(/<script nonce="%sveltekit\.nonce%">/);
    expect(appHtml).toContain("khaopad-theme");
    expect(appHtml).toContain("classList.add");
  });

  it("scopes dark mode to the admin surface (#150)", () => {
    // Unscoped, the pre-paint script darkened the PUBLIC surface for
    // every OS-dark visitor — a downstream's light-branded storefront
    // had prices and nav go invisible under the flipped tokens. Dark
    // mode is an admin feature; both script copies must gate on the
    // /admin path, and leaving the admin must shed the class (the
    // <html> element outlives the admin layout on client navigation).
    for (const [name, src] of [
      ["app.html", appHtml],
      ["THEME_INIT_SCRIPT", themeSrc],
    ] as const) {
      expect(src, name).toMatch(/isAdmin/);
      expect(src, name).toMatch(/indexOf\(['"]\/admin\/['"]\)/);
    }
    // The runtime side: init()'s teardown removes the class so a dark
    // admin can't be carried onto the public surface by client-side nav.
    expect(themeSrc).toMatch(/classList\.remove\(["']dark["']\)/);
  });

  it("nonces the inline script", () => {
    // `csp.mode: "auto"` emits a nonce-based policy. An un-nonced inline
    // script is exactly what broke the downstream fork in #133.
    const scriptTags = appHtml.match(/<script(?![^>]*\bsrc=)[^>]*>/g) ?? [];
    for (const tag of scriptTags) {
      expect(tag).toContain("%sveltekit.nonce%");
    }
  });

  it("keeps the storage key in sync between the two implementations", () => {
    // The pre-paint script and the Svelte state read the same key. If
    // they diverge the symptom is a theme flash — cosmetic enough to
    // pass review, irritating enough to matter.
    const key = themeSrc.match(/THEME_KEY = "([^"]+)"/)?.[1];
    expect(key).toBeTruthy();
    expect(appHtml).toContain(key!);
  });

  it("treats system as live rather than sampled once", () => {
    // Resolving the OS preference a single time at startup would leave a
    // machine that flips to dark at sunset showing a light admin.
    expect(themeSrc).toContain("addEventListener");
    expect(themeSrc).toContain("prefers-color-scheme");
  });

  it("sets color-scheme so UA-rendered controls follow", () => {
    // Scrollbars, form controls and the caret ignore CSS classes.
    expect(themeSrc).toContain("colorScheme");
  });
});

describe("unsaved-changes guard", () => {
  const src = read(join(COMPONENTS, "dirty-state.svelte.ts"));

  it("guards client-side navigation as well as unload", () => {
    // `beforeunload` only fires on full unloads. In a SPA the user
    // leaves by clicking the sidebar, which only `beforeNavigate` sees —
    // covering just one leaves the common case unguarded.
    expect(src).toContain("beforeunload");
    expect(src).toContain("beforeNavigate");
  });

  it("stays quiet while a save is in flight", () => {
    // Otherwise the post-save redirect prompts the user to confirm
    // leaving a page they just successfully saved.
    expect(src).toMatch(/#saving/);
  });
});
