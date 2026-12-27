import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

/**
 * Admin kit guard: typography comes from the kit's `type-*` roles only.
 *
 * WHY
 *
 * A measured audit of 34 admin screens at 375px found 8 font sizes, field
 * labels in 3 sizes (12/13/14), card titles in 3 (12/14/16), help text in
 * 2, selects in 3, and line heights of 1.33–1.43 under Thai text that
 * needs about 1.6. Every one of those came from a page picking its own
 * `text-xs` / `text-sm` / `text-[13px]` / `leading-[18px]`. The kit
 * (src/lib/components/admin/kit, tokens in src/app.css) names the roles;
 * this test keeps pages from drifting back.
 *
 * WHAT IT FLAGS in admin route files and in the kit itself:
 *   - Tailwind size classes: text-xs … text-9xl (any variant prefix);
 *   - arbitrary sizes: text-[13px], text-[0.8rem];
 *   - line heights: leading-[18px], leading-tight, leading-5 …;
 *   - arbitrary pixel values on anything: h-[37px], max-w-[180px].
 *
 * Use `type-title | heading | subheading | body | label | control | help |
 * caption | display` (+ `type-medium` / `type-strong`) and the spacing
 * tokens (`gap-[var(--admin-space-stack)]`) instead.
 *
 * ALLOW-LIST (a ratchet)
 *
 * Screens not yet moved to the kit are listed in kit-guard.allowlist.json
 * with the number of raw classes they had. A listed file may not grow
 * past its number, and a file that shrinks must lower it, so the list
 * only ever goes down. New files get no allowance. After migrating a
 * screen, regenerate the list:
 *
 *   UPDATE_KIT_ALLOWLIST=1 npx vitest run src/lib/components/admin/kit/kit-guard.node.test.ts
 */
const ROOT = process.cwd();
const ROUTES = join(ROOT, "src/routes/(admin)");
const KIT = join(ROOT, "src/lib/components/admin/kit");
const ALLOWLIST = join(KIT, "kit-guard.allowlist.json");

const PATTERNS: [string, RegExp][] = [
  [
    "size",
    /(?<![\w-])(?:[a-z0-9-]+:)*text-(?:xs|sm|base|lg|xl|[2-9]xl)(?![\w-])/g,
  ],
  ["arbitrary size", /(?<![\w-])(?:[a-z0-9-]+:)*text-\[[\d.]+(?:px|rem|em)\]/g],
  [
    "line height",
    /(?<![\w-])(?:[a-z0-9-]+:)*leading-(?:\[[^\]\s]+\]|none|tight|snug|normal|relaxed|loose|\d+)(?![\w-])/g,
  ],
  [
    "arbitrary px",
    /(?<![\w-])(?:[a-z0-9-]+:)*(?!text-|leading-)[a-z][a-z-]*-\[-?[\d.]+px\]/g,
  ],
];

function svelteFiles(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) svelteFiles(full, acc);
    else if (entry.name.endsWith(".svelte")) acc.push(full);
  }
  return acc;
}

/** Raw typography / pixel classes in one file, with the line they are on. */
export function rawClasses(
  source: string,
): { kind: string; match: string; line: number }[] {
  const out: { kind: string; match: string; line: number }[] = [];
  const lines = source.split("\n");
  lines.forEach((text, i) => {
    for (const [kind, re] of PATTERNS) {
      for (const m of text.matchAll(re))
        out.push({ kind, match: m[0], line: i + 1 });
    }
  });
  return out;
}

const files = [...svelteFiles(ROUTES), ...svelteFiles(KIT)];
const counts = Object.fromEntries(
  files
    .map(
      (f) => [relative(ROOT, f), rawClasses(readFileSync(f, "utf8"))] as const,
    )
    .filter(([, hits]) => hits.length > 0)
    .map(([f, hits]) => [f, hits]),
);

if (process.env.UPDATE_KIT_ALLOWLIST) {
  const list = Object.fromEntries(
    Object.entries(counts)
      .filter(([f]) => !f.startsWith("src/lib/components/admin/kit/"))
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([f, hits]) => [f, hits.length]),
  );
  writeFileSync(ALLOWLIST, JSON.stringify(list, null, 2) + "\n");
}

const allow: Record<string, number> = JSON.parse(
  readFileSync(ALLOWLIST, "utf8"),
);

describe("admin kit guard", () => {
  it("scans the admin routes and the kit", () => {
    expect(files.length).toBeGreaterThan(50);
  });

  it("flags the raw classes it claims to", () => {
    const hits = rawClasses(
      `<p class="text-sm md:text-base text-[13px] leading-[18px] leading-tight h-[37px] max-w-[180px]">`,
    ).map((h) => h.match);
    expect(hits).toEqual([
      "text-sm",
      "md:text-base",
      "text-[13px]",
      "leading-[18px]",
      "leading-tight",
      "h-[37px]",
      "max-w-[180px]",
    ]);
    // Tokens, colours and var() lengths are fine.
    expect(
      rawClasses(
        `<p class="type-body text-muted-foreground text-foreground h-[var(--admin-control-h)] gap-[var(--admin-space-field)] text-center text-left">`,
      ),
    ).toEqual([]);
  });

  it("keeps the kit itself free of raw typography", () => {
    const kit = Object.entries(counts).filter(([f]) =>
      f.startsWith("src/lib/components/admin/kit/"),
    );
    expect(
      kit.map(([f, h]) => `${f}: ${h.map((x) => x.match).join(", ")}`),
    ).toEqual([]);
  });

  it("allows raw classes only in listed, not-yet-migrated screens, and only fewer over time", () => {
    const problems: string[] = [];
    for (const [file, hits] of Object.entries(counts)) {
      if (file.startsWith("src/lib/components/admin/kit/")) continue;
      const allowed = allow[file] ?? 0;
      if (hits.length > allowed) {
        const sample = hits
          .slice(0, 5)
          .map((h) => `${h.match} (line ${h.line})`)
          .join(", ");
        problems.push(
          `${file}: ${hits.length} raw type/px classes, allowed ${allowed}. Use the kit's type-* roles. First: ${sample}`,
        );
      } else if (hits.length < allowed) {
        problems.push(
          `${file}: down to ${hits.length} from ${allowed}. Lower its entry in kit-guard.allowlist.json (UPDATE_KIT_ALLOWLIST=1).`,
        );
      }
    }
    for (const file of Object.keys(allow)) {
      if (!counts[file]) {
        problems.push(
          `${file}: now clean (or gone). Remove it from kit-guard.allowlist.json.`,
        );
      }
    }
    expect(problems).toEqual([]);
  });
});
