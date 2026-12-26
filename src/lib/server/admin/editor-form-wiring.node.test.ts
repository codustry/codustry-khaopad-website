import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

/**
 * The publish-time fix needs both halves: the forms must post the
 * browser's offset, and every action must parse with it instead of
 * `new Date(local)` (which runs in the Worker's UTC zone).
 */
const ROUTES = new URL("../../../routes/(admin)/admin/", import.meta.url)
  .pathname;
const read = (p: string) => readFileSync(ROUTES + p, "utf8");

describe("publish-time wiring", () => {
  it.each(["articles/ArticleForm.svelte", "pages/PageForm.svelte"])(
    "%s posts the browser's tz offset",
    (file) => {
      const src = read(file);
      expect(src).toMatch(/name=\{TZ_OFFSET_FIELD\}/);
      expect(src).toMatch(/localInputOffset\(publishedAtLocal\)/);
    },
  );

  it.each([
    "articles/new/+page.server.ts",
    "articles/[id]/+page.server.ts",
    "pages/new/+page.server.ts",
    "pages/[id]/+page.server.ts",
  ])("%s parses with the offset and validates status", (file) => {
    const src = read(file);
    expect(src).toMatch(/readPublishedAt\(form\)/);
    expect(src).not.toMatch(/new Date\(publishedAtLocal\)/);
    expect(src).toMatch(/pickEnum\(/);
    expect(src).toMatch(/isPartialLocalization\(/);
  });
});
