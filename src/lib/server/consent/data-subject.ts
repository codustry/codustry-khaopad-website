/**
 * Data-subject requests (PDPA access and erasure): one registry of
 * handlers, each owning one kind of personal data.
 *
 * `exportDataSubject()` asks every handler for what it holds about an
 * email address; `eraseDataSubject()` asks each to delete or anonymise
 * it and to say what it kept and why (orders, for example, are kept
 * for accounting and tax records). The admin page at /admin/privacy
 * runs both; a plugin or deployment that stores more personal data
 * registers its own handler with `registerDataSubjectHandler()` from
 * server-only code.
 *
 * This is tooling, not legal advice: the operator decides what a
 * request requires and how long records must be kept.
 */
import { drizzle } from "drizzle-orm/d1";
import { eq, or, sql } from "drizzle-orm";
import {
  comments,
  customerAddresses,
  subscribers,
  users,
} from "$lib/server/content/schema";
import { consentEvents, customerMarketingConsent } from "./schema";
import { hashEmail, normalizeEmail } from "./index";

export interface DataSubject {
  /** Normalised (trimmed, lower-case) email. */
  email: string;
  emailHash: string;
  /** Account id when a user with this email exists. */
  userId: string | null;
}

export interface EraseResult {
  /** Rows deleted or anonymised. */
  erased: number;
  /** What was kept and why, shown to the operator. */
  retained?: string;
}

export interface DataSubjectHandler {
  /** Stable key; also the section name in the export. */
  id: string;
  export?(d1: D1Database, subject: DataSubject): Promise<unknown>;
  erase?(d1: D1Database, subject: DataSubject): Promise<EraseResult>;
}

const handlers = new Map<string, DataSubjectHandler>();

/** Add (or replace, by id) a handler. Call from server-only code. */
export function registerDataSubjectHandler(handler: DataSubjectHandler): void {
  handlers.set(handler.id, handler);
}

export function listDataSubjectHandlers(): DataSubjectHandler[] {
  return [...handlers.values()];
}

export async function resolveDataSubject(
  d1: D1Database,
  rawEmail: string,
): Promise<DataSubject | null> {
  const email = normalizeEmail(rawEmail);
  if (!email || !email.includes("@") || email.length > 320) return null;
  const user = await drizzle(d1)
    .select({ id: users.id })
    .from(users)
    .where(sql`lower(${users.email}) = ${email}`)
    .get()
    .catch(() => undefined);
  return { email, emailHash: await hashEmail(email), userId: user?.id ?? null };
}

export interface DataSubjectExport {
  generatedAt: string;
  subject: { email: string; userId: string | null };
  sections: Record<string, unknown>;
  errors: Record<string, string>;
}

export async function exportDataSubject(
  d1: D1Database,
  subject: DataSubject,
  now: Date = new Date(),
): Promise<DataSubjectExport> {
  const sections: Record<string, unknown> = {};
  const errors: Record<string, string> = {};
  for (const h of handlers.values()) {
    if (!h.export) continue;
    try {
      sections[h.id] = await h.export(d1, subject);
    } catch (err) {
      errors[h.id] = err instanceof Error ? err.message : String(err);
    }
  }
  return {
    generatedAt: now.toISOString(),
    subject: { email: subject.email, userId: subject.userId },
    sections,
    errors,
  };
}

export async function eraseDataSubject(
  d1: D1Database,
  subject: DataSubject,
): Promise<{
  results: Record<string, EraseResult>;
  errors: Record<string, string>;
}> {
  const results: Record<string, EraseResult> = {};
  const errors: Record<string, string> = {};
  for (const h of handlers.values()) {
    if (!h.erase) continue;
    try {
      results[h.id] = await h.erase(d1, subject);
    } catch (err) {
      errors[h.id] = err instanceof Error ? err.message : String(err);
    }
  }
  return { results, errors };
}

/** Run a raw statement and return the rows it changed (0 if the table is absent). */
async function changes(
  d1: D1Database,
  query: string,
  ...params: unknown[]
): Promise<number> {
  const res = await d1
    .prepare(query)
    .bind(...params)
    .run();
  return Number(res.meta?.changes ?? 0);
}

// ─── Built-in handlers ──────────────────────────────────────

registerDataSubjectHandler({
  id: "consent",
  async export(d1, s) {
    const db = drizzle(d1);
    const where = s.userId
      ? or(
          eq(consentEvents.userId, s.userId),
          eq(consentEvents.emailHash, s.emailHash),
        )
      : eq(consentEvents.emailHash, s.emailHash);
    const [marketing, events] = await Promise.all([
      db
        .select()
        .from(customerMarketingConsent)
        .where(eq(customerMarketingConsent.email, s.email))
        .get(),
      db.select().from(consentEvents).where(where!).all(),
    ]);
    return { marketing: marketing ?? null, events };
  },
  async erase(d1, s) {
    let erased = await changes(
      d1,
      "DELETE FROM customer_marketing_consent WHERE email = ?1",
      s.email,
    );
    erased += await changes(
      d1,
      "DELETE FROM consent_events WHERE email_hash = ?1 OR (?2 IS NOT NULL AND user_id = ?2)",
      s.emailHash,
      s.userId,
    );
    return { erased };
  },
});

registerDataSubjectHandler({
  id: "account",
  async export(d1, s) {
    if (!s.userId) return null;
    const db = drizzle(d1);
    const [user, addresses] = await Promise.all([
      db
        .select({
          id: users.id,
          name: users.name,
          email: users.email,
          role: users.role,
          createdAt: users.createdAt,
        })
        .from(users)
        .where(eq(users.id, s.userId))
        .get(),
      db
        .select()
        .from(customerAddresses)
        .where(eq(customerAddresses.userId, s.userId))
        .all(),
    ]);
    return { user: user ?? null, addresses };
  },
  async erase(d1, s) {
    if (!s.userId) return { erased: 0 };
    const erased = await changes(
      d1,
      "DELETE FROM customer_addresses WHERE user_id = ?1",
      s.userId,
    );
    return {
      erased,
      // Deleting a login is a separate, deliberate step (it may be staff).
      retained:
        "The sign-in account itself is kept; delete it from Users if it should go too.",
    };
  },
});

registerDataSubjectHandler({
  id: "newsletter",
  async export(d1, s) {
    return (
      (await drizzle(d1)
        .select({
          email: subscribers.email,
          locale: subscribers.locale,
          source: subscribers.source,
          confirmedAt: subscribers.confirmedAt,
          unsubscribedAt: subscribers.unsubscribedAt,
          createdAt: subscribers.createdAt,
        })
        .from(subscribers)
        .where(sql`lower(${subscribers.email}) = ${s.email}`)
        .get()) ?? null
    );
  },
  async erase(d1, s) {
    return {
      erased: await changes(
        d1,
        "DELETE FROM subscribers WHERE lower(email) = ?1",
        s.email,
      ),
    };
  },
});

registerDataSubjectHandler({
  id: "comments",
  async export(d1, s) {
    return drizzle(d1)
      .select({
        id: comments.id,
        articleId: comments.articleId,
        authorName: comments.authorName,
        body: comments.body,
        status: comments.status,
        submittedAt: comments.submittedAt,
      })
      .from(comments)
      .where(sql`lower(${comments.authorEmail}) = ${s.email}`)
      .all();
  },
  async erase(d1, s) {
    return {
      erased: await changes(
        d1,
        "DELETE FROM comments WHERE lower(author_email) = ?1",
        s.email,
      ),
    };
  },
});

registerDataSubjectHandler({
  id: "orders",
  async export(d1, s) {
    const res = await d1
      .prepare(
        `SELECT id, order_number, status, total_satang, created_at, paid_at,
                shipping_address_json, billing_address_json, marketing_consent_json
           FROM shop_orders WHERE email = ?1 ORDER BY created_at DESC LIMIT 1000`,
      )
      .bind(s.email)
      .all();
    return res.results ?? [];
  },
  async erase() {
    // Orders and invoices are business records with their own legal
    // retention; they are left untouched. The checkout marketing
    // opt-in on them is history, and the current opt-in is gone with
    // the consent section.
    return {
      erased: 0,
      retained:
        "Orders are kept for accounting and tax records; review them separately if they must be anonymised.",
    };
  },
});

registerDataSubjectHandler({
  id: "conversions",
  async export(d1, s) {
    const res = await d1
      .prepare(
        `SELECT c.event_id, c.status, c.results_json, c.created_at
           FROM conversion_outbox c JOIN shop_orders o ON o.id = c.order_id
          WHERE o.email = ?1`,
      )
      .bind(s.email)
      .all();
    return res.results ?? [];
  },
  async erase(d1, s) {
    // Queued server-side conversions (and their IP / UA / cookies).
    return {
      erased: await changes(
        d1,
        "DELETE FROM conversion_outbox WHERE order_id IN (SELECT id FROM shop_orders WHERE email = ?1)",
        s.email,
      ),
    };
  },
});
