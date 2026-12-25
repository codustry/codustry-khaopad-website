/**
 * Markdown → plain text for feed descriptions.
 *
 * Merchant Center, Meta and TikTok show the description as plain text
 * and flag leftover markup ("**", "#", raw HTML). This is a light
 * stripper, not a Markdown parser: it keeps the words and drops the
 * syntax, which is all a listing needs.
 */
export function markdownToPlainText(md: string): string {
  return (
    md
      // fenced code markers (keep the code text)
      .replace(/^\s*(```|~~~).*$/gm, "")
      // images: drop entirely
      .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
      // links: keep the label
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      // raw HTML tags
      .replace(/<[^>]+>/g, " ")
      // headings, blockquotes, list markers, horizontal rules
      .replace(/^\s{0,3}#{1,6}\s+/gm, "")
      .replace(/^\s*>\s?/gm, "")
      .replace(/^\s*([-*+]|\d+[.)])\s+/gm, "")
      .replace(/^\s*([-*_]\s*){3,}$/gm, "")
      // emphasis / code / strike markers
      .replace(/(\*\*|__|~~|`)/g, "")
      .replace(/(^|[\s(])[*_]([^*_\n]+)[*_]/g, "$1$2")
      // common entities
      .replace(/&nbsp;/g, " ")
      .replace(/&amp;/g, "&")
      // collapse whitespace; paragraphs become single spaces
      .replace(/\s+/g, " ")
      .trim()
  );
}
