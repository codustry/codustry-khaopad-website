/**
 * Admin chrome names the site, not the engine: every admin tab title
 * and the sidebar brand go through adminBrand()/adminTitle(), which use
 * settings.siteName first. A deployment that names its site never sees
 * "Khao Pad" there.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = new URL("../../../../", import.meta.url).pathname;

function walk(dir: string, out: string[]): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path, out);
    else if (name.endsWith(".svelte")) out.push(path);
  }
  return out;
}

const files = [
  ...walk(join(ROOT, "src/routes/(admin)"), []),
  ...walk(join(ROOT, "src/lib/components/admin"), []),
];

describe("admin chrome uses the site name", () => {
  it("no admin <title> ends with the engine name", () => {
    const bad: string[] = [];
    for (const file of files) {
      const src = readFileSync(file, "utf8");
      for (const m of src.matchAll(/<title>([\s\S]*?)<\/title>/g)) {
        const title = m[1];
        if (/m\.cms_app_name\(\)|Khao Pad/.test(title)) {
          bad.push(`${relative(ROOT, file)}: ${title.trim()}`);
        }
      }
    }
    expect(bad).toEqual([]);
  });

  it("every admin page title ends with the brand", () => {
    const missing: string[] = [];
    for (const file of files) {
      const src = readFileSync(file, "utf8");
      for (const m of src.matchAll(/<title>([\s\S]*?)<\/title>/g)) {
        const title = m[1];
        // The OAuth consent screen names the client app instead.
        if (title.includes("data.clientName")) continue;
        if (!/adminBrand\(\)|adminTitle\(/.test(title)) {
          missing.push(`${relative(ROOT, file)}: ${title.trim()}`);
        }
      }
    }
    expect(missing).toEqual([]);
  });

  it("the sidebar and sign-in screens have no hard-coded engine brand", () => {
    for (const rel of [
      "src/lib/components/admin/Sidebar.svelte",
      "src/routes/(admin)/admin/login/+page.svelte",
      "src/routes/(admin)/admin/signup/+page.svelte",
      "src/routes/(admin)/admin/forgot-password/+page.svelte",
      "src/routes/(admin)/admin/reset-password/+page.svelte",
    ]) {
      const src = readFileSync(join(ROOT, rel), "utf8");
      expect(src, rel).not.toMatch(/['">]Khao Pad['"<.]/);
      expect(src, rel).toContain("adminBrand(");
    }
  });
});
