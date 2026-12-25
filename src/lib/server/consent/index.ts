/**
 * PDPA consent v2: the server-side consent log and per-channel
 * marketing consent.
 *
 * The cookie banner's cookie (`$lib/consent`) is the visitor's own copy
 * of their choice and is what client-side gates read. This module keeps
 * the operator's copy, the proof of consent:
 *
 *  - `consent_events`: one row per decision (who, which purposes or
 *    channels, granted or withdrawn, policy version, source, keyed IP
 *    hash, timestamp). Rows older than the retention window are pruned,
 *    except the latest row of each identified subject, which is the
 *    record of their current state.
 *  - `customer_marketing_consent`: the current email / LINE / SMS
 *    marketing opt-in per customer (normalised email), default off.
 *
 * Nothing here sends anything to a third party.
 */
import { drizzle } from "drizzle-orm/d1";
import { and, desc, eq, gte, lt, or, type SQL } from "drizzle-orm";
import { nanoid } from "nanoid";
import {
  CONSENT_COOKIE,
  CONSENT_MAX_AGE_S,
  CONSENT_VERSION,
  normalizePolicyVersion,
  serializeConsent,
  type ConsentRecord,
} from "$lib/consent";
import { consentEvents, customerMarketingConsent } from "./schema";

export { consentEvents, customerMarketingConsent };

export const CONSENT_SOURCES = [
  "banner",
  "footer",
  "account",
  "checkout",
  "unsubscribe",
  "admin",
] as const;
export type ConsentSource = (typeof CONSENT_SOURCES)[number];

export const CONSENT_ACTIONS = ["granted", "withdrawn", "partial"] as const;
export type ConsentAction = (typeof CONSENT_ACTIONS)[number];

/** Per-purpose values of one decision; omitted = not covered by it. */
export interface PurposeDecision {
  analytics?: boolean;
  marketing?: boolean;
  personalisation?: boolean;
}

export interface MarketingChannels {
  email: boolean;
  line: boolean;
  sms: boolean;
}

export const NO_CHANNELS: MarketingChannels = Object.freeze({
  email: false,
  line: false,
  sms: false,
});

/** Default retention for superseded consent rows (about 3 years). */
export const DEFAULT_CONSENT_RETENTION_DAYS = 1095;
/** Floor so a typo cannot wipe the log (proof must outlive a session). */
export const MIN_CONSENT_RETENTION_DAYS = 30;
export const MAX_CONSENT_RETENTION_DAYS = 3650;

export interface ConsentSettings {
  policyVersion: string;
  retentionDays: number;
}

/** Read the consent settings from site settings, with defaults. */
export function consentSettings(
  settings: Record<string, unknown> | null | undefined,
): ConsentSettings {
  const rawDays = Number(settings?.consentRetentionDays);
  const retentionDays =
    Number.isFinite(rawDays) && rawDays > 0
      ? Math.min(
          MAX_CONSENT_RETENTION_DAYS,
          Math.max(MIN_CONSENT_RETENTION_DAYS, Math.floor(rawDays)),
        )
      : DEFAULT_CONSENT_RETENTION_DAYS;
  return {
    policyVersion: normalizePolicyVersion(settings?.consentPolicyVersion),
    retentionDays,
  };
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/** SHA-256 of the normalised email: the log's key for guests. */
export function hashEmail(email: string): Promise<string> {
  return sha256Hex(normalizeEmail(email));
}

export interface ConsentSubject {
  userId?: string | null;
  anonId?: string | null;
  emailHash?: string | null;
}

/** Retention groups rows by this key: user beats email beats anon. */
export function subjectKeyFor(s: ConsentSubject): string {
  if (s.userId) return `user:${s.userId}`;
  if (s.emailHash) return `email:${s.emailHash}`;
  if (s.anonId) return `anon:${s.anonId}`;
  return "anon:unknown";
}

/** granted = every covered value on, withdrawn = every one off. */
export function deriveAction(
  values: ReadonlyArray<boolean | null | undefined>,
): ConsentAction {
  const covered = values.filter((v): v is boolean => typeof v === "boolean");
  if (covered.length === 0 || covered.every((v) => !v)) return "withdrawn";
  if (covered.every((v) => v)) return "granted";
  return "partial";
}

export interface ConsentEventInput extends ConsentSubject {
  purposes?: PurposeDecision;
  channels?: Partial<MarketingChannels>;
  policyVersion: string;
  source: ConsentSource;
  ipHash?: string | null;
  now?: Date;
}

const bool = (v: boolean | undefined) => (typeof v === "boolean" ? v : null);

/** Append one decision to the consent log. Returns the new row id. */
export async function recordConsentEvent(
  d1: D1Database,
  input: ConsentEventInput,
): Promise<string> {
  const purposes = input.purposes ?? {};
  const channels = input.channels ?? {};
  const values = [
    bool(purposes.analytics),
    bool(purposes.marketing),
    bool(purposes.personalisation),
    bool(channels.email),
    bool(channels.line),
    bool(channels.sms),
  ];
  const id = nanoid();
  await drizzle(d1)
    .insert(consentEvents)
    .values({
      id,
      subjectKey: subjectKeyFor(input),
      userId: input.userId ?? null,
      anonId: input.anonId ?? null,
      emailHash: input.emailHash ?? null,
      analytics: values[0],
      marketing: values[1],
      personalisation: values[2],
      channelEmail: values[3],
      channelLine: values[4],
      channelSms: values[5],
      action: deriveAction(values),
      policyVersion: normalizePolicyVersion(input.policyVersion),
      source: input.source,
      ipHash: input.ipHash ?? null,
      createdAt: (input.now ?? new Date()).toISOString(),
    });
  return id;
}

export interface MarketingConsentState extends MarketingChannels {
  policyVersion: string | null;
  source: string | null;
  updatedAt: string;
}

export async function getMarketingConsent(
  d1: D1Database,
  email: string,
): Promise<MarketingConsentState | null> {
  const row = await drizzle(d1)
    .select()
    .from(customerMarketingConsent)
    .where(eq(customerMarketingConsent.email, normalizeEmail(email)))
    .get();
  if (!row) return null;
  return {
    email: row.emailOptIn,
    line: row.lineOptIn,
    sms: row.smsOptIn,
    policyVersion: row.policyVersion,
    source: row.source,
    updatedAt: row.updatedAt,
  };
}

export interface SetMarketingConsentInput {
  email: string;
  userId?: string | null;
  /** Channels to change; omitted channels keep their current value. */
  channels: Partial<MarketingChannels>;
  policyVersion: string;
  source: ConsentSource;
  ipHash?: string | null;
  now?: Date;
}

/**
 * Change a customer's marketing channels and log the decision. Only
 * the channels passed are changed and logged. Returns the new state.
 */
export async function setMarketingConsent(
  d1: D1Database,
  input: SetMarketingConsentInput,
): Promise<MarketingChannels> {
  const email = normalizeEmail(input.email);
  if (!email) throw new Error("email required");
  const now = input.now ?? new Date();
  const current = (await getMarketingConsent(d1, email)) ?? NO_CHANNELS;
  const next: MarketingChannels = {
    email: input.channels.email ?? current.email,
    line: input.channels.line ?? current.line,
    sms: input.channels.sms ?? current.sms,
  };
  const policyVersion = normalizePolicyVersion(input.policyVersion);
  const updatable = {
    emailOptIn: next.email,
    lineOptIn: next.line,
    smsOptIn: next.sms,
    policyVersion,
    source: input.source,
    updatedAt: now.toISOString(),
  };
  await drizzle(d1)
    .insert(customerMarketingConsent)
    .values({ email, userId: input.userId ?? null, ...updatable })
    .onConflictDoUpdate({
      target: customerMarketingConsent.email,
      // Keep a known user id when the caller (a guest checkout) has none.
      set: input.userId ? { ...updatable, userId: input.userId } : updatable,
    });
  await recordConsentEvent(d1, {
    userId: input.userId ?? null,
    emailHash: await hashEmail(email),
    channels: input.channels,
    policyVersion,
    source: input.source,
    ipHash: input.ipHash ?? null,
    now,
  });
  return next;
}

/**
 * Delete consent rows older than the retention window, except the
 * latest row of each identified (user or email) subject. Anonymous
 * rows go entirely once past the window: their cookie (1 year) is long
 * gone by then. Returns the number of rows deleted.
 */
export async function pruneConsentEvents(
  d1: D1Database,
  retentionDays: number,
  now: Date = new Date(),
): Promise<number> {
  const days = Math.max(MIN_CONSENT_RETENTION_DAYS, Math.floor(retentionDays));
  const cutoff = new Date(now.getTime() - days * 86_400_000).toISOString();
  const res = await d1
    .prepare(
      `DELETE FROM consent_events
        WHERE created_at < ?1
          AND (
            subject_key LIKE 'anon:%'
            OR id NOT IN (
              SELECT id FROM (
                SELECT id, ROW_NUMBER() OVER (
                  PARTITION BY subject_key ORDER BY created_at DESC, id DESC
                ) AS rn
                FROM consent_events
              ) WHERE rn = 1
            )
          )`,
    )
    .bind(cutoff)
    .run();
  return Number(res.meta?.changes ?? 0);
}

const PRUNE_KEY = "consent:lastPruneAt";
const PRUNE_EVERY_MS = 24 * 60 * 60 * 1000;

/**
 * Prune at most once a day, throttled through KV, so retention runs
 * without a scheduler. Never throws.
 */
export async function maybePruneConsentEvents(
  env: { DB: D1Database; CONTENT_CACHE?: KVNamespace },
  retentionDays: number,
  now: Date = new Date(),
): Promise<number> {
  try {
    const kv = env.CONTENT_CACHE;
    if (kv) {
      const last = Date.parse((await kv.get(PRUNE_KEY)) ?? "");
      if (Number.isFinite(last) && now.getTime() - last < PRUNE_EVERY_MS) {
        return 0;
      }
      await kv.put(PRUNE_KEY, now.toISOString());
    }
    return await pruneConsentEvents(env.DB, retentionDays, now);
  } catch (err) {
    console.warn(
      "[consent] prune failed:",
      err instanceof Error ? err.message : err,
    );
    return 0;
  }
}

export interface ConsentEventFilter {
  source?: string | null;
  action?: string | null;
  /** An email (hashed here) or a user id. */
  subject?: string | null;
  from?: string | null;
  to?: string | null;
}

export type ConsentEventRow = typeof consentEvents.$inferSelect;

async function filterWhere(f: ConsentEventFilter): Promise<SQL | undefined> {
  const clauses: SQL[] = [];
  if (f.source && (CONSENT_SOURCES as readonly string[]).includes(f.source)) {
    clauses.push(eq(consentEvents.source, f.source as ConsentSource));
  }
  if (f.action && (CONSENT_ACTIONS as readonly string[]).includes(f.action)) {
    clauses.push(eq(consentEvents.action, f.action as ConsentAction));
  }
  const subject = f.subject?.trim();
  if (subject) {
    if (subject.includes("@")) {
      clauses.push(eq(consentEvents.emailHash, await hashEmail(subject)));
    } else {
      clauses.push(
        or(
          eq(consentEvents.userId, subject),
          eq(consentEvents.anonId, subject),
        )!,
      );
    }
  }
  if (f.from && /^\d{4}-\d{2}-\d{2}$/.test(f.from)) {
    clauses.push(gte(consentEvents.createdAt, `${f.from}T00:00:00.000Z`));
  }
  if (f.to && /^\d{4}-\d{2}-\d{2}$/.test(f.to)) {
    // Inclusive end date: everything before the next day.
    const next = new Date(`${f.to}T00:00:00.000Z`);
    next.setUTCDate(next.getUTCDate() + 1);
    clauses.push(lt(consentEvents.createdAt, next.toISOString()));
  }
  return clauses.length ? and(...clauses) : undefined;
}

export async function listConsentEvents(
  d1: D1Database,
  filter: ConsentEventFilter,
  opts: { limit: number; offset?: number },
): Promise<ConsentEventRow[]> {
  const where = await filterWhere(filter);
  const q = drizzle(d1).select().from(consentEvents);
  return (where ? q.where(where) : q)
    .orderBy(desc(consentEvents.createdAt), desc(consentEvents.id))
    .limit(opts.limit)
    .offset(opts.offset ?? 0)
    .all();
}

/** Maximum rows in one CSV export (an export is a page of the log). */
export const CONSENT_CSV_MAX_ROWS = 50_000;

const CSV_COLUMNS: Array<[string, (r: ConsentEventRow) => unknown]> = [
  ["created_at", (r) => r.createdAt],
  ["action", (r) => r.action],
  ["source", (r) => r.source],
  ["policy_version", (r) => r.policyVersion],
  ["subject_key", (r) => r.subjectKey],
  ["user_id", (r) => r.userId],
  ["anon_id", (r) => r.anonId],
  ["email_hash", (r) => r.emailHash],
  ["analytics", (r) => r.analytics],
  ["marketing", (r) => r.marketing],
  ["personalisation", (r) => r.personalisation],
  ["channel_email", (r) => r.channelEmail],
  ["channel_line", (r) => r.channelLine],
  ["channel_sms", (r) => r.channelSms],
  ["ip_hash", (r) => r.ipHash],
  ["id", (r) => r.id],
];

function csvCell(v: unknown): string {
  if (v === null || v === undefined) return "";
  const s = typeof v === "boolean" ? (v ? "1" : "0") : String(v);
  // Neutralise spreadsheet formulas, then quote when needed.
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function consentEventsToCsv(rows: readonly ConsentEventRow[]): string {
  const lines = [CSV_COLUMNS.map(([h]) => h).join(",")];
  for (const r of rows) {
    lines.push(CSV_COLUMNS.map(([, get]) => csvCell(get(r))).join(","));
  }
  return lines.join("\r\n") + "\r\n";
}

export interface CookieWriter {
  set(
    name: string,
    value: string,
    opts: {
      path: string;
      httpOnly?: boolean;
      sameSite?: "lax" | "strict" | "none";
      secure?: boolean;
      maxAge?: number;
    },
  ): void;
}

/** Build the cookie record for a decision made now. */
export function consentRecordFor(
  purposes: Required<PurposeDecision>,
  policyVersion: string,
  anonId: string | null | undefined,
  now: Date = new Date(),
): ConsentRecord {
  return {
    ts: now.toISOString(),
    analytics: purposes.analytics,
    marketing: purposes.marketing,
    personalisation: purposes.personalisation,
    v: CONSENT_VERSION,
    pv: normalizePolicyVersion(policyVersion),
    id: anonId && /^[A-Za-z0-9_-]{8,32}$/.test(anonId) ? anonId : nanoid(16),
  };
}

/** Write the visitor's copy (readable by the banner, so not httpOnly). */
export function writeConsentCookie(
  cookies: CookieWriter,
  record: ConsentRecord,
): void {
  cookies.set(CONSENT_COOKIE, serializeConsent(record), {
    path: "/",
    httpOnly: false, // readable by client so the banner can hide
    sameSite: "lax",
    secure: true,
    maxAge: CONSENT_MAX_AGE_S,
  });
}
