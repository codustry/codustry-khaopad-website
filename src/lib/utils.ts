import { type ClassValue, clsx } from "clsx";
import { twMerge } from "tailwind-merge";

/** Merge Tailwind classes (shadcn/ui helper) */
export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/** Format a date string for display */
export function formatDate(date: string, locale: string = "en"): string {
  return new Date(date).toLocaleDateString(
    locale === "th" ? "th-TH" : "en-US",
    {
      year: "numeric",
      month: "long",
      day: "numeric",
    },
  );
}

/** A slug as stored: lowercase ASCII words joined by single hyphens. */
export const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Derived slugs are capped (at a word boundary where possible). */
export const SLUG_MAX_LENGTH = 96;

/**
 * Latin letters that Unicode NFKD does not decompose to ASCII. Without
 * this map they were simply dropped ("Straße" -> "strae").
 */
const TRANSLITERATE: Record<string, string> = {
  ß: "ss",
  æ: "ae",
  œ: "oe",
  ø: "o",
  đ: "d",
  ð: "d",
  ł: "l",
  þ: "th",
  ı: "i",
  ħ: "h",
};

/**
 * Generate a URL-safe ASCII slug from text.
 *
 * Slugs are always English-only and shared across all locales — when the user
 * writes a Thai title, they must provide an English title (or explicit slug)
 * for the canonical URL. Non-Latin characters are stripped; Latin letters
 * with diacritics are folded and a few (ß, æ, œ, ø, ...) transliterated.
 * `_`, `.` and whitespace separate words.
 *
 * A value that is already a valid slug is returned unchanged, so existing
 * slugs stay stable however these rules evolve.
 *
 * Examples:
 *   slugify("Hello World")        -> "hello-world"
 *   slugify("My First Post!")     -> "my-first-post"
 *   slugify("Straße Øresund")     -> "strasse-oresund"
 *   slugify("foo_bar Node.js")    -> "foo-bar-node-js"
 *   slugify("สวัสดี Hello")       -> "hello"
 *   slugify("สวัสดี")              -> ""   (caller must validate non-empty)
 */
export function slugify(text: string): string {
  if (SLUG_RE.test(text)) return text;
  const slug = text
    .toLowerCase()
    .replace(/[ßæœøđðłþıħ]/g, (c) => TRANSLITERATE[c] ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "") // strip combining diacritics
    .replace(/[^\x20-\x7e]/g, "") // ASCII printable only
    .replace(/[\s_.]+/g, "-") // word separators
    .replace(/[^a-z0-9-]/g, "") // letters/digits/hyphen
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (slug.length <= SLUG_MAX_LENGTH) return slug;
  const cut = slug.slice(0, SLUG_MAX_LENGTH);
  const lastHyphen = cut.lastIndexOf("-");
  return (
    lastHyphen > SLUG_MAX_LENGTH / 2 ? cut.slice(0, lastHyphen) : cut
  ).replace(/-+$/g, "");
}

/**
 * Auto-generate a slug from the English title of an article.
 *
 * The slug is derived from the English locale's title (the canonical one for URLs).
 * Throws if the English title would produce an empty slug — slugs cannot be derived
 * from non-Latin titles, so the user must supply an English title.
 */
export function generateSlugFromTitle(englishTitle: string): string {
  const slug = slugify(englishTitle);
  if (!slug) {
    throw new Error(
      "Cannot generate slug: English title is required and must contain ASCII letters or digits.",
    );
  }
  return slug;
}

/** Truncate text to a max length */
export function truncate(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text;
  return text.slice(0, maxLength).trimEnd() + "...";
}
