/**
 * Guard: no English in the Thai admin.
 *
 * Two checks, both driven by `admin-no-english.allow.json`:
 *
 * 1. Catalogue. A Thai value for an admin key (a key the admin source
 *    calls, or a `cms_` / `admin_` / `shop_admin_` key) must not simply
 *    repeat the English value while it still has Latin words that are
 *    not on the `terms` allow-list (brand and technical names such as
 *    GA4, LINE, Stripe, SKU). A Thai value that mixes in English words
 *    is caught too ("…เมื่อสถานะเป็น Published…").
 *
 * 2. Markup. Admin `.svelte` files must not carry user-visible English
 *    outside Paraglide: text nodes, and literal `aria-label`,
 *    `placeholder`, `title`, `alt`, `label` or `description` attributes.
 *    Script, style, comments, `{expressions}` and `<code>` / `<kbd>` /
 *    `<pre>` contents are skipped. A word passes when it is on the
 *    `terms` allow-list; a whole snippet can be allowed per file under
 *    `snippets`.
 *
 * Both checks look for Latin words of three or more letters, so
 * "฿", "SKU", "1." and "—" never trip them on their own.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { adminMessageKeys } from "$lib/i18n/admin-locale-coverage";
import {
  latinWords,
  scriptedStrings,
  visibleStrings,
} from "$lib/i18n/admin-english-scan";

const ROOT = new URL("../../../../", import.meta.url).pathname;

const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

interface Allow {
  /** Brand, product and technical names that stay in Latin script. */
  terms: string[];
  /** Catalogue keys whose Thai value may keep Latin words: key → reason. */
  keys: Record<string, string>;
  /** Whole files skipped by the markup scan: path → reason. */
  files: Record<string, string>;
  /** Exact markup strings allowed per file: path → { snippet → reason }. */
  snippets: Record<string, Record<string, string>>;
}

const allow = JSON.parse(
  read("src/routes/(admin)/admin/admin-no-english.allow.json"),
) as Allow;

const en = JSON.parse(read("messages/en.json")) as Record<string, string>;
const th = JSON.parse(read("messages/th.json")) as Record<string, string>;

const foreignWords = (text: string, minLength = 3) =>
  latinWords(text, allow.terms, minLength);

/* ---------------------------------------------------------------- */
/* 1. Catalogue                                                      */
/* ---------------------------------------------------------------- */

const ADMIN_KEYS = new Set([
  ...adminMessageKeys(ROOT),
  ...Object.keys(en).filter((k) => /^(cms_|admin_|shop_admin_)/.test(k)),
]);
const ALLOWED_KEYS = new Set(Object.keys(allow.keys));

describe("th.json admin values are Thai", () => {
  it("covers a realistic admin key set", () => {
    expect(ADMIN_KEYS.size).toBeGreaterThan(500);
  });

  it("no admin value is left in English", () => {
    const bad: string[] = [];
    for (const key of ADMIN_KEYS) {
      if (ALLOWED_KEYS.has(key)) continue;
      const value = th[key];
      if (typeof value !== "string") continue;
      const words = foreignWords(value);
      if (words.length > 0) bad.push(`${key}: ${words.join(", ")}`);
    }
    expect(bad).toEqual([]);
  });

  it("no admin value is just the English text", () => {
    // Stricter on purpose: "API id" has no 3-letter word besides API.
    const bad: string[] = [];
    for (const key of ADMIN_KEYS) {
      if (ALLOWED_KEYS.has(key)) continue;
      const value = th[key];
      if (typeof value !== "string" || value !== en[key]) continue;
      const words = foreignWords(value, 2);
      if (words.length > 0) bad.push(`${key}: ${value}`);
    }
    expect(bad).toEqual([]);
  });

  it("allow-listed keys still exist", () => {
    for (const key of ALLOWED_KEYS) expect(en[key], key).toBeTypeOf("string");
  });
});

/* ---------------------------------------------------------------- */
/* 2. Markup                                                         */
/* ---------------------------------------------------------------- */

const ADMIN_UI_DIRS = [
  "src/routes/(admin)",
  "src/lib/components/admin",
  "src/lib/components/editor",
];

function walk(dir: string, out: string[]): void {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path, out);
    else if (name.endsWith(".svelte")) out.push(path);
  }
}

const files: string[] = [];
for (const dir of ADMIN_UI_DIRS) walk(join(ROOT, dir), files);

describe("admin markup has no hard-coded English", () => {
  it("finds the admin components", () => {
    expect(files.length).toBeGreaterThan(100);
  });

  it("every visible literal is Thai, a Paraglide call or allow-listed", () => {
    const bad: string[] = [];
    for (const file of files) {
      const rel = relative(ROOT, file);
      if (rel in allow.files) continue;
      const snippets = new Set(Object.keys(allow.snippets[rel] ?? {}));
      const source = readFileSync(file, "utf8");
      for (const s of [...visibleStrings(source), ...scriptedStrings(source)]) {
        if (snippets.has(s)) continue;
        if (foreignWords(s).length > 0) bad.push(`${rel}: ${s}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it("allow-listed snippets are still present (no stale entries)", () => {
    for (const rel of Object.keys(allow.files)) {
      expect(statSync(join(ROOT, rel)).isFile(), rel).toBe(true);
    }
    for (const [rel, list] of Object.entries(allow.snippets)) {
      const source = read(rel);
      const seen = new Set([
        ...visibleStrings(source),
        ...scriptedStrings(source),
      ]);
      for (const s of Object.keys(list)) {
        expect(seen.has(s), `${rel}: ${s}`).toBe(true);
      }
    }
  });
});

describe("scanner", () => {
  it("flags English text, attributes and skips Paraglide / code", () => {
    const src = `<script>const a = "Hidden words";</script>
<h1>{m.cms_title()}</h1>
<p>Plain English here</p>
<input placeholder="SAVE10 example" aria-label={m.x()} />
<code>GET /api/things</code>
<span title="ชื่อร้าน">ร้านของฉัน</span>`;
    const strings = visibleStrings(src);
    expect(strings).toContain("Plain English here");
    expect(strings).toContain("SAVE10 example");
    expect(strings.join(" ")).not.toContain("Hidden");
    expect(strings.join(" ")).not.toContain("GET");
    expect(foreignWords("ร้านของฉัน")).toEqual([]);
    expect(foreignWords("เชื่อมต่อ LINE และ Stripe")).toEqual([]);
    expect(foreignWords("เมื่อสถานะเป็น Published")).toEqual(["Published"]);
    expect(foreignWords("ลิงก์ของหน้า (slug)")).toEqual([]);
    expect(foreignWords("เปลี่ยน slug ของสินค้า")).toEqual(["slug"]);
  });
});

describe("admin money", () => {
  it('always shows "฿", never "THB 1,234.00"', () => {
    // formatSatang's en-US default prints "THB"; the admin passes "th".
    const bad: string[] = [];
    for (const file of files) {
      const src = readFileSync(file, "utf8");
      for (const line of src.split("\n")) {
        if (line.includes("formatSatang(") && !line.includes("'th'")) {
          bad.push(`${relative(ROOT, file)}: ${line.trim()}`);
        }
      }
    }
    expect(bad).toEqual([]);
  });
});
