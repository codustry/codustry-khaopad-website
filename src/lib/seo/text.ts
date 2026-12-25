/**
 * Plain-text helpers for search-listing copy (meta descriptions, SERP
 * previews). Pure: the admin SERP preview runs the
 * same code as the storefront `<head>`, so the preview cannot drift.
 */
import { renderMarkdown } from "$lib/markdown";

/** Google shows roughly this many characters of a meta description. */
export const META_DESCRIPTION_MAX = 155;
/** Roughly what fits in a desktop result title before truncation. */
export const SEO_TITLE_MAX = 60;

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

function decodeEntities(text: string): string {
  return text.replace(
    /&(#x[0-9a-f]+|#\d+|[a-z]+);/gi,
    (whole, body: string) => {
      if (body[0] === "#") {
        const code =
          body[1] === "x" || body[1] === "X"
            ? parseInt(body.slice(2), 16)
            : parseInt(body.slice(1), 10);
        return Number.isFinite(code) && code > 0 && code <= 0x10ffff
          ? String.fromCodePoint(code)
          : whole;
      }
      return ENTITIES[body.toLowerCase()] ?? whole;
    },
  );
}

/**
 * Markdown → one line of plain text: rendered through the same
 * sanitiser the page uses (so headings, emphasis, links, images and
 * raw HTML all disappear), tags dropped, entities decoded, whitespace
 * collapsed. Image alt text is not kept: it describes the picture, not
 * the product.
 */
export function markdownToPlainText(
  markdown: string | null | undefined,
): string {
  if (!markdown) return "";
  const html = renderMarkdown(markdown)
    // Block boundaries become spaces so "Title</h2><p>Body" ≠ "TitleBody".
    .replace(/<\/(p|h[1-6]|li|blockquote|pre|tr|td|th|div)>/gi, " ")
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<[^>]*>/g, "");
  return decodeEntities(html).replace(/\s+/g, " ").trim();
}

/**
 * Cut `text` to at most `max` characters (counted in grapheme clusters,
 * so a Thai base character never loses its tone mark or vowel) at a
 * word boundary, adding "…" when anything was removed. Thai has no
 * spaces between words, so boundaries come from `Intl.Segmenter`'s
 * dictionary-based word breaking for the given locale.
 */
export function truncateText(text: string, max: number, locale = "en"): string {
  const clean = text.replace(/\s+/g, " ").trim();
  const graphemes = [
    ...new Intl.Segmenter(locale, { granularity: "grapheme" }).segment(clean),
  ];
  if (graphemes.length <= max) return clean;

  const budget = max - 1; // room for the ellipsis
  let out = "";
  let used = 0;
  for (const { segment } of new Intl.Segmenter(locale, {
    granularity: "word",
  }).segment(clean)) {
    const len = [
      ...new Intl.Segmenter(locale, { granularity: "grapheme" }).segment(
        segment,
      ),
    ].length;
    if (used + len > budget) break;
    out += segment;
    used += len;
  }
  out = out.trimEnd();
  // A single word longer than the budget: fall back to a grapheme cut.
  if (!out) {
    out = graphemes
      .slice(0, budget)
      .map((g) => g.segment)
      .join("")
      .trimEnd();
  }
  return `${out.replace(/[\s,.;:!?、，—–-]+$/u, "")}…`;
}

/** Plain-text meta description from Markdown, cut for a search result. */
export function metaDescriptionFromMarkdown(
  markdown: string | null | undefined,
  locale = "en",
  max = META_DESCRIPTION_MAX,
): string | undefined {
  const text = markdownToPlainText(markdown);
  return text ? truncateText(text, max, locale) : undefined;
}
