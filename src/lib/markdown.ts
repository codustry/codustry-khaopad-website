import { marked } from "marked";
import { isSafeUrl } from "./safe-url";

/**
 * Markdown → safe HTML for every `{@html}` of CMS or shop markdown.
 *
 * `marked` passes raw HTML through untouched, so a body could carry
 * `<script>`, `<img onerror>`, `<meta http-equiv=refresh>`, a phishing
 * `<form>` or a `javascript:` link onto the site origin (which is also
 * the admin origin). Its output is re-serialised through an allowlist:
 *
 *  - only the tags in {@link ALLOWED_TAGS} survive; any other tag is
 *    dropped (its text kept), and the tags in {@link DROP_WITH_CONTENT}
 *    are dropped together with everything inside them;
 *  - only the attributes listed per tag survive, plus `class` everywhere
 *    (the shop's product-embed cards use it); every `on*` handler,
 *    `style`, `id` and `srcdoc` is gone;
 *  - `href` must be relative or http(s) / mailto / tel; `src` relative
 *    or http(s);
 *  - comments, doctypes, CDATA and anything that does not parse as a
 *    clean tag become text (`&lt;`), so the browser never sees markup
 *    this module did not write itself.
 *
 * Workers have no DOM, so this is a small tokenizer rather than
 * DOMPurify. It is safe by construction: every tag in the output is
 * written here from a parsed, allowlisted name and escaped values.
 *
 * Pure and dependency-free beyond `marked`, so the admin editor preview
 * uses the same function as the public site.
 */

const ALLOWED_TAGS: Record<string, readonly string[]> = {
  h1: [],
  h2: [],
  h3: [],
  h4: [],
  h5: [],
  h6: [],
  p: [],
  br: [],
  hr: [],
  ul: [],
  ol: ["start"],
  li: [],
  a: ["href", "title"],
  strong: [],
  b: [],
  em: [],
  i: [],
  u: [],
  del: [],
  ins: [],
  s: [],
  sub: [],
  sup: [],
  small: [],
  mark: [],
  abbr: ["title"],
  kbd: [],
  code: [],
  pre: [],
  blockquote: [],
  img: ["src", "alt", "title", "width", "height"],
  video: ["src", "poster", "controls", "width", "height", "loop", "muted"],
  audio: ["src", "controls", "loop", "muted"],
  source: ["src", "type"],
  table: [],
  caption: [],
  thead: [],
  tbody: [],
  tfoot: [],
  tr: [],
  th: ["align", "colspan", "rowspan"],
  td: ["align", "colspan", "rowspan"],
  div: [],
  span: [],
  figure: [],
  figcaption: [],
  details: ["open"],
  summary: [],
  // GFM task lists: `<input type="checkbox" disabled checked>` only.
  input: ["type", "checked", "disabled"],
};

/** Attributes allowed on every allowed tag. */
const GLOBAL_ATTRS = ["class"];

/** Attributes written without a value. */
const BOOLEAN_ATTRS = new Set([
  "controls",
  "loop",
  "muted",
  "open",
  "checked",
  "disabled",
]);

const VOID_TAGS = new Set(["br", "hr", "img", "input", "source"]);

/** Dropped along with their whole content. */
const DROP_WITH_CONTENT = new Set([
  "script",
  "style",
  "iframe",
  "object",
  "embed",
  "template",
  "noscript",
  "noembed",
  "noframes",
  "textarea",
  "title",
  "xmp",
  "select",
  "svg",
  "math",
  "frameset",
  "plaintext",
]);

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00a0",
  colon: ":",
  tab: "\t",
  newline: "\n",
  sol: "/",
  lpar: "(",
  rpar: ")",
};

/** Decode entities in an attribute value as a browser would (enough for URL checks). */
function decodeEntities(value: string): string {
  return value.replace(
    /&(#x[0-9a-f]+|#[0-9]+|[a-z]+);?/gi,
    (whole, body: string) => {
      if (body[0] === "#") {
        const code =
          body[1] === "x" || body[1] === "X"
            ? parseInt(body.slice(2), 16)
            : parseInt(body.slice(1), 10);
        if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return "";
        return String.fromCodePoint(code);
      }
      const named = NAMED_ENTITIES[body.toLowerCase()];
      return named ?? whole;
    },
  );
}

function escapeAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

const ATTR_RE =
  /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
const START_TAG_RE =
  /<([a-z][a-z0-9-]*)((?:\s+[^\s"'>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*\/?>/iy;
const END_TAG_RE = /<\/([a-z][a-z0-9-]*)\s*>/iy;

/** Allowed attributes of one tag, or null when the tag must be dropped. */
function cleanAttrs(tag: string, raw: string): string | null {
  const allowed = ALLOWED_TAGS[tag];
  const seen = new Set<string>();
  let out = "";
  for (const m of raw.matchAll(ATTR_RE)) {
    const name = m[1].toLowerCase();
    if (seen.has(name)) continue; // browsers keep the first occurrence
    seen.add(name);
    if (!allowed.includes(name) && !GLOBAL_ATTRS.includes(name)) continue;
    const value = decodeEntities(m[2] ?? m[3] ?? m[4] ?? "");
    if (
      name === "href" &&
      !isSafeUrl(value, ["http", "https", "mailto", "tel"])
    )
      continue;
    if (
      (name === "src" || name === "poster") &&
      !isSafeUrl(value, ["http", "https"])
    )
      continue;
    if (name === "align" && !/^(left|right|center)$/i.test(value)) continue;
    if (
      name === "type" &&
      tag === "input" &&
      value.toLowerCase() !== "checkbox"
    )
      continue;
    if (
      name === "type" &&
      tag === "source" &&
      !/^[\w.+-]+\/[\w.+-]+$/.test(value)
    )
      continue;
    if (
      ["start", "width", "height", "colspan", "rowspan"].includes(name) &&
      !/^\d{1,5}$/.test(value)
    ) {
      continue;
    }
    if (BOOLEAN_ATTRS.has(name)) {
      out += ` ${name}`;
      continue;
    }
    out += ` ${name}="${escapeAttr(value)}"`;
  }
  // A task-list checkbox is display-only.
  if (tag === "input") {
    if (!/\stype="checkbox"/.test(out)) return null;
    if (!/\sdisabled\b/.test(out)) out += " disabled";
  }
  return out;
}

/** Sanitise an HTML string (normally `marked` output) to the allowlist. */
export function sanitizeHtml(html: string): string {
  let out = "";
  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf("<", i);
    if (lt === -1) {
      out += html.slice(i);
      break;
    }
    out += html.slice(i, lt);

    if (html.startsWith("<!--", lt)) {
      const close = html.indexOf("-->", lt + 4);
      if (close !== -1) {
        i = close + 3; // comment dropped
        continue;
      }
    }

    END_TAG_RE.lastIndex = lt;
    const end = END_TAG_RE.exec(html);
    if (end) {
      const tag = end[1].toLowerCase();
      if (Object.hasOwn(ALLOWED_TAGS, tag) && !VOID_TAGS.has(tag)) {
        out += `</${tag}>`;
      }
      i = lt + end[0].length;
      continue;
    }

    START_TAG_RE.lastIndex = lt;
    const start = START_TAG_RE.exec(html);
    if (start) {
      const tag = start[1].toLowerCase();
      i = lt + start[0].length;
      if (DROP_WITH_CONTENT.has(tag)) {
        const closeRe = new RegExp(`</${tag}\\s*>`, "gi");
        closeRe.lastIndex = i;
        const close = closeRe.exec(html);
        i = close ? close.index + close[0].length : html.length;
        continue;
      }
      if (Object.hasOwn(ALLOWED_TAGS, tag)) {
        const attrs = cleanAttrs(tag, start[2]);
        if (attrs !== null) out += `<${tag}${attrs}>`;
      }
      continue;
    }

    // Not a tag we can parse cleanly: keep it as text.
    out += "&lt;";
    i = lt + 1;
  }
  return out;
}

/**
 * Markdown → sanitised HTML. Use for every `{@html}` of CMS or shop
 * markdown (article and page bodies, product and collection
 * descriptions, the RSS feed, the editor preview).
 */
export function renderMarkdown(markdown: string | null | undefined): string {
  const html = marked.parse(markdown ?? "", { async: false }) as string;
  return sanitizeHtml(html);
}
