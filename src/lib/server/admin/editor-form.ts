/**
 * Shared parsing for the article and page editor form actions.
 *
 * These were cast straight from `FormData` (`String(x) as "draft" | ...`),
 * so a crafted POST could store an arbitrary status, and a zone-less
 * datetime-local value was parsed in the Worker's zone (UTC) instead of the
 * editor's. Centralised here so the four actions agree.
 */
import { parseDateTimeLocal, TZ_OFFSET_FIELD } from "$lib/datetime-local";

export const ARTICLE_STATUSES = ["draft", "published", "archived"] as const;
export type ArticleStatus = (typeof ARTICLE_STATUSES)[number];

export const PAGE_STATUSES = ["draft", "published"] as const;
export type PageStatus = (typeof PAGE_STATUSES)[number];

export const PAGE_TEMPLATES = ["default", "landing", "legal"] as const;
export type PageTemplate = (typeof PAGE_TEMPLATES)[number];

/** Return `raw` if it is one of `allowed`, `fallback` if absent, else `null`. */
export function pickEnum<T extends string>(
  raw: FormDataEntryValue | null,
  allowed: readonly T[],
  fallback: T,
): T | null {
  if (raw === null || raw === "") return fallback;
  const v = String(raw);
  return (allowed as readonly string[]).includes(v) ? (v as T) : null;
}

/**
 * Read `published_at_local` + the browser's offset from the form.
 * `{ ok: false }` means the value was present but unparseable.
 */
/**
 * The publish-date field is a datetime-local input, so it only carries
 * minutes. When the submitted time is the stored time with its seconds
 * dropped, the editor did not change it: keep the stored value so an
 * untouched save doesn't rewrite published_at.
 */
export function keepStoredPublishedAt(
  submitted: string | null,
  stored: string | null | undefined,
): string | null {
  if (!submitted || !stored) return submitted;
  const s = new Date(stored).getTime();
  const t = new Date(submitted).getTime();
  if (Number.isNaN(s) || Number.isNaN(t)) return submitted;
  return Math.floor(s / 60_000) * 60_000 === t ? stored : submitted;
}

export function readPublishedAt(form: FormData) {
  return parseDateTimeLocal(
    String(form.get("published_at_local") ?? ""),
    String(form.get(TZ_OFFSET_FIELD) ?? ""),
  );
}

/**
 * True when a secondary-locale version was started but is not saveable:
 * some field is filled while the title or body is still empty. Saving it
 * silently dropped everything the editor typed, so callers reject it with
 * a 400 and keep the values instead.
 */
export function isPartialLocalization(fields: {
  title: string;
  body: string;
  others?: string[];
}): boolean {
  const title = fields.title.trim();
  const body = fields.body.trim();
  const any =
    !!title || !!body || (fields.others ?? []).some((v) => v.trim() !== "");
  return any && (!title || !body);
}

export const PARTIAL_TH_ERROR =
  "Thai title and body are both required to save a Thai version. Fill both, or clear all Thai fields.";
export const INVALID_STATUS_ERROR = "Invalid status.";
export const INVALID_PUBLISHED_AT_ERROR =
  "Invalid publish date. Use the date picker or clear the field.";
