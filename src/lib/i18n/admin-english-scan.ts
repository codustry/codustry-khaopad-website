/**
 * Scanner behind the "no English in the Thai admin" guard
 * (`src/routes/(admin)/admin/admin-no-english.node.test.ts`).
 *
 * Plain string functions, no Node APIs, so they are easy to test and to
 * run by hand when the guard fails.
 */

/**
 * Latin words (`minLength`+ letters) in `text` that are not allow-listed
 * `terms`. Terms with a space or punctuation ("LINE Tag", "(slug)") match
 * as phrases.
 */
export function latinWords(
  text: string,
  terms: readonly string[],
  minLength = 3,
): string[] {
  const single = new Set(terms.map((t) => t.toLowerCase()));
  const phrases = terms
    .filter((t) => !/^[\w-]+$/.test(t))
    .sort((a, b) => b.length - a.length);
  let cleaned = text;
  for (const p of phrases) cleaned = cleaned.split(p).join(" ");
  cleaned = cleaned
    // Paraglide placeholders, URLs, emails, domains, paths, file names.
    .replace(/\{[^}]*\}/g, " ")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/\S+@\S+\.\S+/g, " ")
    .replace(/\b[\w-]+\.(com|dev|io|co\.th)\S*/g, " ")
    .replace(/(^|[\s(])\/[\w/.[\]…-]*/g, " ")
    .replace(/[\w/.-]+\.(md|txt|html|json|ts|js|toml)\b/g, " ")
    // CSS tokens, colours, lengths: --color-primary, #rrggbb, 0.75rem.
    .replace(/--[\w-]+/g, " ")
    .replace(/#[a-z0-9]+/gi, " ")
    .replace(/\b\d+(\.\d+)?(px|rem|em)\b/g, " ")
    // Identifiers: TONBAB_API_KEY, utm_campaign, payments:write, X-Foo-Id.
    .replace(/\b\w+(?:_\w+)+\b/g, " ")
    .replace(/[\w*]+:[\w*]+/g, " ")
    .replace(/\bX-[\w-]+/g, " ")
    // Codes, SKUs and ID masks: SAVE10, TEE-M-01, G-XXXXXXXXXX.
    .replace(/\b(?=[A-Z0-9-]*\d)[A-Z0-9]+(?:-[A-Z0-9]+)*\b/g, " ")
    .replace(/\b[A-Z0-9-]*XXX[A-Z0-9-]*\b/g, " ");
  return (cleaned.match(/[A-Za-z](?:[A-Za-z'’-]*[A-Za-z])?/g) ?? [])
    .filter((w) => w.replace(/[^A-Za-z]/g, "").length >= minLength)
    .filter((w) => !single.has(w.toLowerCase()))
    .filter((w) => !single.has(w.toLowerCase().replace(/['’]s$/, "")));
}

/** Remove balanced `{…}` expressions, string-aware inside the braces. */
export function stripExpressions(src: string): string {
  let out = "";
  let depth = 0;
  let quote: string | null = null;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (depth === 0) {
      if (c === "{") {
        depth = 1;
        out += " ";
      } else out += c;
      continue;
    }
    if (quote) {
      if (c === "\\") i++;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === "/" && src[i + 1] === "/") {
      const end = src.indexOf("\n", i);
      i = end === -1 ? src.length : end;
    } else if (c === "/" && src[i + 1] === "*") {
      const end = src.indexOf("*/", i + 2);
      i = end === -1 ? src.length : end + 1;
    } else if (c === '"' || c === "'" || c === "`") quote = c;
    else if (c === "{") depth++;
    else if (c === "}") depth--;
  }
  return out;
}

const CHECKED_ATTRS =
  /\s(aria-label|placeholder|title|alt|label|description)\s*=\s*"([^"]*)"/g;

/** A tag; quoted attribute values may contain ">" (`class="[&>*]:p-0"`). */
const TAG = /<[a-zA-Z/!](?:[^>"]|"[^"]*")*>/g;

/** User-visible literal strings in a Svelte component's markup. */
export function visibleStrings(source: string): string[] {
  let markup = source
    .replace(/<script\b[\s\S]*?<\/script>/g, " ")
    .replace(/<style\b[\s\S]*?<\/style>/g, " ")
    .replace(/<!--[\s\S]*?-->/g, " ");
  markup = stripExpressions(markup).replace(
    /<(code|kbd|pre)\b[^>]*>[\s\S]*?<\/\1\s*>/g,
    " ",
  );
  const found: string[] = [];
  for (const tag of markup.match(TAG) ?? []) {
    for (const m of tag.matchAll(CHECKED_ATTRS)) found.push(m[2].trim());
  }
  for (const text of markup.split(TAG)) {
    const t = text.replace(/\s+/g, " ").trim();
    if (t) found.push(t);
  }
  return found.filter((s) => s.length > 0);
}

/** String literals that read like UI prose ("Save", "Saving…"). */
const PROSE = /^[A-Z][a-z]+(?:[\s,.…:!?)(-]|$)/;
const NOT_PROSE =
  /^(?:Arrow\w*|Escape|Enter|Tab|Backspace|Delete|Home|End|Page(?:Up|Down)|Content-Type|Bearer\b)/;

/**
 * UI text hidden in JavaScript: string literals inside markup
 * `{expressions}` that read like prose, and `label:` / `title:` /
 * `description:` / `placeholder:` properties anywhere in the file
 * (option lists, breadcrumbs, nav items).
 */
export function scriptedStrings(source: string): string[] {
  const found: string[] = [];
  const literal = /(["'`])((?:\\.|(?!\1)[^\\\n])*)\1/g;

  // 1. Prose literals inside markup expressions.
  const markup = source
    .replace(/<script\b[\s\S]*?<\/script>/g, " ")
    .replace(/<style\b[\s\S]*?<\/style>/g, " ")
    .replace(/<!--[\s\S]*?-->/g, " ");
  for (const expr of expressions(markup)) {
    for (const m of expr.matchAll(literal)) {
      const s = m[2].trim();
      if (m[1] === "`" && s.includes("${")) continue;
      if (PROSE.test(s) && !NOT_PROSE.test(s)) found.push(s);
    }
  }

  // 2. Text-carrying properties anywhere (script included).
  const prop =
    /\b(label|title|description|placeholder|heading|header|caption|ariaLabel|emptyText|helpText)\s*:\s*(["'`])((?:\\.|(?!\2)[^\\\n])*)\2/g;
  for (const m of source.matchAll(prop)) {
    const s = m[3].trim();
    if (m[2] === "`" && s.includes("${")) continue;
    if (/[A-Za-z]{3,}/.test(s) && !/^[a-z0-9_.:/-]+$/.test(s)) found.push(s);
  }
  return found;
}

/** The contents of top-level `{…}` expressions in markup. */
function expressions(markup: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let start = 0;
  for (let i = 0; i < markup.length; i++) {
    const c = markup[i];
    if (depth === 0) {
      if (c === "{") {
        depth = 1;
        start = i + 1;
      }
      continue;
    }
    if (quote) {
      if (c === "\\") i++;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") quote = c;
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) out.push(markup.slice(start, i));
  }
  return out;
}
