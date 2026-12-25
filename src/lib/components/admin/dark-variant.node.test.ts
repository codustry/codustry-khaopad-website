/**
 * Dark mode is an admin feature (#150): `dark:` must follow the `.dark`
 * class the admin theme sets, never the visitor's OS. QA admin-ux:
 * - OS-dark storefront visitors got `dark:text-green-400` on a light
 *   background ("Verified purchase" 1.57:1, "In stock" 1.77:1);
 * - the dark admin's markdown preview had no `dark:prose-invert`
 *   (#364153 on #191a1d, 1.68:1).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (p: string) =>
  readFileSync(new URL(p, import.meta.url).pathname, "utf8");

const css = read("../../../app.css");
const reviews = read("../../../plugins/reviews/ReviewsSection.svelte");
const editor = read("../editor/MarkdownEditor.svelte");

describe("dark variant", () => {
  it("binds Tailwind's dark: to the .dark class, not prefers-color-scheme", () => {
    expect(css).toMatch(
      /@custom-variant dark \(&:where\(\.dark, \.dark \*\)\);/,
    );
    expect(css).not.toMatch(/@media \(prefers-color-scheme/);
  });
});

describe("storefront 'Verified purchase' badge", () => {
  const badge = /\{#if review\.verified\}\s*<span\s+class="([^"]+)"/.exec(
    reviews,
  )?.[1];

  it("exists", () => {
    expect(badge).toBeTruthy();
  });

  it("uses green-800 text (green-700 on the green-600/10 tint is 4.4:1)", () => {
    expect(badge).toContain("text-green-800");
    expect(badge).not.toContain("text-green-700");
  });

  it("has no dark: override (the storefront is never dark)", () => {
    expect(badge).not.toMatch(/\bdark:/);
  });
});

describe("markdown editor preview", () => {
  it("inverts prose in the dark admin", () => {
    expect(editor).toMatch(/class="prose prose-sm[^"]*\bdark:prose-invert\b/);
  });
});
