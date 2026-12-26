import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

/**
 * Page layout guard: every admin screen sits in the kit's width system.
 *
 * WHY
 *
 * A sweep of every admin route (scripts/admin-layout-audit.mjs) found the
 * same admin rendering its content column at a dozen different widths
 * and two horizontal anchors: settings pages at 672px pinned to the
 * sidebar next to settings pages that filled 1600px, lists that grew with
 * the window, back links in three places. Each page had picked a width
 * (or none) on its own. The kit `Page` now owns width, gutter and the
 * header rhythm (PageShell.svelte, tokens `--admin-page-*` in app.css);
 * this test keeps pages from opting out again.
 *
 * RULES, for every +page.svelte under src/routes/(admin)/admin except the
 * signed-out screens (login, signup, invite, password reset):
 *
 *   1. The page's root is the kit `<Page>` (or a page template that
 *      renders one: TaxonomyIndex, ProductForm), with an explicit
 *      `width="narrow" | "default" | "wide"`. Hidden helper forms
 *      (`<form class="hidden">`) may come first.
 *   2. No `PageShell` / `PageHeader` composed by hand; `Page` renders both.
 *   3. No hand-rolled page column: no `container` class, no element that
 *      combines `mx-auto` with a `max-w-*`, no width / padding / margin
 *      override in `<Page class="…">`.
 *
 * ALLOW-LIST (a ratchet)
 *
 * page-layout.allowlist.json lists files allowed to break a rule, with
 * the number of problems they had. It can only go down; it is empty
 * today. Regenerate after fixing a page:
 *
 *   UPDATE_PAGE_LAYOUT_ALLOWLIST=1 npx vitest run src/lib/components/admin/page-layout.node.test.ts
 */
const ROOT = process.cwd();
const ADMIN = join(ROOT, "src/routes/(admin)/admin");
const ALLOWLIST = join(
  ROOT,
  "src/lib/components/admin/page-layout.allowlist.json",
);

const UNSHELLED = [
  "login",
  "signup",
  "invite",
  "forgot-password",
  "reset-password",
];

/** Components that render the kit Page for the routes that use them. */
const TEMPLATES: Record<string, string> = {
  TaxonomyIndex: "src/lib/components/admin/TaxonomyIndex.svelte",
  ProductForm: "src/routes/(admin)/admin/shop/products/ProductForm.svelte",
};

/**
 * The kit catalogue shows PageHeader as a specimen inside a card; it is
 * still a kit Page itself, so only rule 2 is waived for it.
 */
const SPECIMENS = ["src/routes/(admin)/admin/kit/+page.svelte"];

const WIDTH = /\swidth=["'](narrow|default|wide)["']/;

function pages(dir = ADMIN, acc: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, e.name);
    if (e.isDirectory()) pages(full, acc);
    else if (e.name === "+page.svelte") acc.push(full);
  }
  return acc;
}

/** Markup only: no script, style, head or comments. */
function template(src: string): string {
  return src
    .replace(/<script[\s\S]*?<\/script>/g, "")
    .replace(/<style[\s\S]*?<\/style>/g, "")
    .replace(/<svelte:head>[\s\S]*?<\/svelte:head>/g, "")
    .replace(/<!--[\s\S]*?-->/g, "");
}

/** Template without snippet definitions, to find the page root. */
export function markup(src: string): string {
  let s = template(src);
  // Snippet definitions (nesting-aware): they are not the page root.
  for (;;) {
    const start = s.indexOf("{#snippet");
    if (start === -1) break;
    let depth = 0;
    let i = start;
    let end = -1;
    while (i < s.length) {
      if (s.startsWith("{#snippet", i)) depth++;
      else if (s.startsWith("{/snippet}", i)) {
        depth--;
        if (depth === 0) {
          end = i + "{/snippet}".length;
          break;
        }
      }
      i++;
    }
    if (end === -1) break;
    s = s.slice(0, start) + s.slice(end);
  }
  return s;
}

/** Opening tags in order, read with brace and quote awareness. */
export function openingTags(s: string): { name: string; tag: string }[] {
  const out: { name: string; tag: string }[] = [];
  for (let i = 0; i < s.length; i++) {
    if (s[i] !== "<" || !/[A-Za-z]/.test(s[i + 1] ?? "")) continue;
    let depth = 0;
    let quote = "";
    let j = i + 1;
    for (; j < s.length; j++) {
      const c = s[j];
      if (quote) {
        if (c === quote) quote = "";
      } else if (c === '"' || c === "'") quote = c;
      else if (c === "{") depth++;
      else if (c === "}") depth--;
      else if (c === ">" && depth === 0) break;
    }
    const tag = s.slice(i, j + 1);
    out.push({ name: /^<([\w.:-]+)/.exec(tag)![1], tag });
    i = j;
  }
  return out;
}

/** Layout problems in one page (or template) source. */
export function layoutProblems(
  src: string,
  isTemplate = false,
  specimen = false,
): string[] {
  const problems: string[] = [];
  const tags = openingTags(template(src));
  const visible = openingTags(markup(src)).filter(
    (t) =>
      !(t.name === "form" && /class=["'][^"']*\bhidden\b/.test(t.tag)) &&
      !(t.name === "input" && /type=["']hidden["']/.test(t.tag)),
  );
  // Rule 1: the root.
  const root = visible[0];
  if (!root) problems.push("no markup");
  else if (root.name in TEMPLATES && !isTemplate) {
    // Checked through the template's own source.
  } else if (root.name !== "Page") {
    problems.push(`root is <${root.name}>, not the kit <Page>`);
  } else if (!WIDTH.test(root.tag)) {
    problems.push(`<Page> has no width="narrow|default|wide"`);
  }
  // Rule 2.
  for (const t of specimen ? [] : tags) {
    if (t.name === "PageShell" || t.name === "PageHeader")
      problems.push(`composes <${t.name}> by hand; use <Page>`);
  }
  // Rule 3.
  for (const t of tags) {
    const cls = /\sclass=(?:"([^"]*)"|'([^']*)')/.exec(t.tag);
    const c = cls ? (cls[1] ?? cls[2]) : "";
    if (/(?:^|\s)container(?:\s|$)/.test(c))
      problems.push(`<${t.name}> uses the container class`);
    if (/(?:^|\s)mx-auto(?:\s|$)/.test(c) && /(?:^|\s)max-w-/.test(c))
      problems.push(
        `<${t.name}> hand-rolls a centred column (mx-auto + max-w-*)`,
      );
    if (
      t.name === "Page" &&
      /(?:^|\s)(?:[a-z]+:)*(?:max-w-|w-|p[xytblr]?-|m[xytblr]?-)/.test(c)
    )
      problems.push(`<Page class> overrides width, padding or margin: ${c}`);
  }
  return problems;
}

const files = pages().filter((f) => {
  const r = relative(ADMIN, f).split("\\").join("/");
  return !UNSHELLED.some(
    (u) => r === `${u}/+page.svelte` || r.startsWith(`${u}/`),
  );
});
const found: Record<string, string[]> = {};
for (const f of files) {
  const rel = relative(ROOT, f).split("\\").join("/");
  const p = layoutProblems(
    readFileSync(f, "utf8"),
    false,
    SPECIMENS.includes(rel),
  );
  if (p.length) found[rel] = p;
}
for (const t of Object.values(TEMPLATES)) {
  const p = layoutProblems(readFileSync(join(ROOT, t), "utf8"), true);
  if (p.length) found[t] = p;
}

if (process.env.UPDATE_PAGE_LAYOUT_ALLOWLIST) {
  writeFileSync(
    ALLOWLIST,
    JSON.stringify(
      Object.fromEntries(
        Object.entries(found)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([f, p]) => [f, p.length]),
      ),
      null,
      2,
    ) + "\n",
  );
}
const allow: Record<string, number> = JSON.parse(
  readFileSync(ALLOWLIST, "utf8"),
);

describe("admin page layout guard", () => {
  it("scans every shelled admin page", () => {
    expect(files.length).toBeGreaterThan(55);
  });

  it("recognises a compliant page and the ways out of the system", () => {
    expect(
      layoutProblems(
        `<script>let x = 1;</script>\n<svelte:head><title>x</title></svelte:head>\n{#snippet a()}<div class="mx-auto max-w-sm"></div>{/snippet}\n<form class="hidden" use:enhance={() => async ({ update }) => update()}></form>\n<Page title="x" width="narrow">\n<Card />\n</Page>`,
      ),
    ).toEqual([
      // A snippet is not the root, but it is still rendered markup.
      "<div> hand-rolls a centred column (mx-auto + max-w-*)",
    ]);
    expect(layoutProblems(`<Page title="x"><p /></Page>`)).toEqual([
      `<Page> has no width="narrow|default|wide"`,
    ]);
    expect(layoutProblems(`<Page title="x" width="form"><p /></Page>`)).toEqual(
      [`<Page> has no width="narrow|default|wide"`],
    );
    expect(
      layoutProblems(
        `<PageShell width="wide"><PageHeader title="x" /></PageShell>`,
      ),
    ).toEqual([
      "root is <PageShell>, not the kit <Page>",
      "composes <PageShell> by hand; use <Page>",
      "composes <PageHeader> by hand; use <Page>",
    ]);
    expect(
      layoutProblems(
        `<Page title="x" width="wide" class="max-w-3xl"><div class="container"><div class="mx-auto max-w-md"></div></div></Page>`,
      ),
    ).toEqual([
      "<Page class> overrides width, padding or margin: max-w-3xl",
      "<div> uses the container class",
      "<div> hand-rolls a centred column (mx-auto + max-w-*)",
    ]);
  });

  it("keeps every admin page on the kit width system (allow-list only shrinks)", () => {
    const problems: string[] = [];
    for (const [file, p] of Object.entries(found)) {
      const allowed = allow[file] ?? 0;
      if (p.length > allowed)
        problems.push(`${file}: ${p.join("; ")} (allowed ${allowed})`);
      else if (p.length < allowed)
        problems.push(
          `${file}: down to ${p.length} from ${allowed}. Lower it in page-layout.allowlist.json (UPDATE_PAGE_LAYOUT_ALLOWLIST=1).`,
        );
    }
    for (const file of Object.keys(allow))
      if (!found[file])
        problems.push(
          `${file}: now clean. Remove it from page-layout.allowlist.json.`,
        );
    expect(problems).toEqual([]);
  });
});
