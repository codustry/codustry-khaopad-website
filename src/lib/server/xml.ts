/** XML helpers for hand-built feeds (RSS). */

/**
 * Characters XML 1.0 forbids outright (C0 controls other than tab, LF
 * and CR, plus U+FFFE / U+FFFF). One in a title or body makes the whole
 * feed unparseable, so they are removed.
 */
// eslint-disable-next-line no-control-regex
const XML_ILLEGAL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g;

/**
 * Wrap text in a CDATA section. A literal `]]>` in the body would end
 * the section early (breaking the feed, or letting the body inject
 * elements such as extra `<item>`s), so it is split across two
 * sections.
 */
export function cdata(s: string): string {
  return `<![CDATA[${s.replace(XML_ILLEGAL, "").replaceAll("]]>", "]]]]><![CDATA[>")}]]>`;
}

/** Minimal XML escaping for RSS title/description values. */
export function escapeXml(s: string): string {
  return s
    .replace(XML_ILLEGAL, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}
