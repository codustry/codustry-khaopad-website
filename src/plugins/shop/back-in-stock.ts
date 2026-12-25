import { dbErrorMessage } from "$lib/db-error";
/**
 * Back-in-stock notifications (v3.17, #160 Phase D4).
 *
 * Capture: the product page posts (variantId, email, locale) for a
 * sold-out variant → `subscribeBackInStock` (dedupe via the UNIQUE
 * (variant_id, email) index — INSERT OR IGNORE, so double-submits and
 * re-subscribes while still waiting are silent no-ops).
 *
 * Double opt-in: a new signup is only mailed a CONFIRMATION link
 * (`sendBackInStockConfirmation`); restock mail goes to confirmed rows
 * only, so nobody can sign a third party up for mail. A signed-in
 * customer subscribing their own verified address is confirmed at once.
 * SHOP_BIS_DOUBLE_OPT_IN=off restores single opt-in. Unconfirmed rows
 * are pruned after a week (`pruneUnconfirmedBackInStock`, cron sweep).
 *
 * Unsubscribe: every restock mail carries an unsubscribe link (body and
 * `List-Unsubscribe` header), keyed by the row's random `token`; one
 * click deletes the signup.
 *
 * Send: `notifyBackInStock` fires from the admin adjust-inventory
 * action whenever on_hand INCREASES. Best-effort batch over Resend
 * (same idiom as email.ts): capped at 50 recipients per restock,
 * each row claimed `notifiedAt` (conditional UPDATE) BEFORE its send is
 * attempted — a Resend hiccup or two concurrent restocks must never
 * cause a double-mail (notify-once beats retry for marketing-adjacent
 * mail).
 */
import { isValidEmail } from "$lib/email";
import { drizzle } from "drizzle-orm/d1";
import { and, eq, isNotNull, isNull } from "drizzle-orm";
import { nanoid } from "nanoid";
import { backInStockSubscriptions } from "./schema-retention";
import {
  shopProductLocalizations,
  shopProducts,
  shopProductVariants,
} from "./schema";
import type { ResendEnv } from "./email";

/** Max notifications sent per restock event. */
export const BIS_NOTIFY_CAP = 50;

export type SubscribeResult =
  | {
      ok: true;
      deduped: boolean;
      /** True when the row may be mailed (confirmed, or opt-in is off). */
      confirmed: boolean;
      /** The row's token — for the confirmation mail while unconfirmed. */
      token: string;
    }
  | { ok: false; error: "INVALID_EMAIL" | "UNKNOWN_VARIANT" };

/** Double opt-in is on unless SHOP_BIS_DOUBLE_OPT_IN=off. */
export function backInStockDoubleOptIn(env: {
  SHOP_BIS_DOUBLE_OPT_IN?: string;
}): boolean {
  const v = (env.SHOP_BIS_DOUBLE_OPT_IN ?? "").trim().toLowerCase();
  return v !== "off" && v !== "false" && v !== "0";
}

/** Unconfirmed signups older than this are deleted by the sweep. */
export const BIS_UNCONFIRMED_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Add a (variant, email) pair to the waitlist.
 *
 * A previously NOTIFIED row for the same pair is replaced — being
 * mailed once must not block a customer from waiting for the *next*
 * restock. A pending (un-notified) row dedupes silently.
 *
 * `confirmed: true` marks the row confirmed (signed-in owner of the
 * address, or double opt-in switched off); otherwise it waits for the
 * confirmation link.
 */
export async function subscribeBackInStock(
  d1: D1Database,
  input: {
    variantId: string;
    email: string;
    locale?: string;
    confirmed?: boolean;
  },
): Promise<SubscribeResult> {
  const email = input.email.trim().toLowerCase();
  if (!isValidEmail(email)) return { ok: false, error: "INVALID_EMAIL" };

  const db = drizzle(d1);
  const variant = await db
    .select({ id: shopProductVariants.id })
    .from(shopProductVariants)
    .where(eq(shopProductVariants.id, input.variantId))
    .limit(1)
    .get();
  if (!variant) return { ok: false, error: "UNKNOWN_VARIANT" };

  // Clear an already-NOTIFIED row so the UNIQUE index admits the
  // re-sub. Pending rows are left alone — the INSERT OR IGNORE below
  // is what makes a duplicate pending subscribe a no-op.
  await db
    .delete(backInStockSubscriptions)
    .where(
      and(
        eq(backInStockSubscriptions.variantId, input.variantId),
        eq(backInStockSubscriptions.email, email),
        isNotNull(backInStockSubscriptions.notifiedAt),
      ),
    );

  const now = new Date().toISOString();
  const token = nanoid(32);
  const confirmedAt = input.confirmed ? now : null;
  const res = await d1
    .prepare(
      `INSERT OR IGNORE INTO back_in_stock_subscriptions
         (id, variant_id, email, locale, created_at, notified_at, token, confirmed_at)
       VALUES (?1, ?2, ?3, ?4, ?5, NULL, ?6, ?7)`,
    )
    .bind(
      nanoid(),
      input.variantId,
      email,
      input.locale === "th" ? "th" : "en",
      now,
      token,
      confirmedAt,
    )
    .run();
  const inserted = (res.meta as { changes?: number })?.changes ?? 1;
  if (inserted > 0) {
    return { ok: true, deduped: false, confirmed: !!confirmedAt, token };
  }

  // Existing pending row. A confirming caller confirms it; a row from
  // before tokens existed gets one, and counts as confirmed (see
  // adoptLegacyBackInStock).
  if (input.confirmed) {
    await d1
      .prepare(
        `UPDATE back_in_stock_subscriptions SET confirmed_at = ?1
         WHERE variant_id = ?2 AND email = ?3 AND confirmed_at IS NULL`,
      )
      .bind(now, input.variantId, email)
      .run();
  }
  await d1
    .prepare(
      `UPDATE back_in_stock_subscriptions
          SET token = ?1, confirmed_at = COALESCE(confirmed_at, created_at)
       WHERE variant_id = ?2 AND email = ?3 AND token IS NULL`,
    )
    .bind(token, input.variantId, email)
    .run();
  const row = await db
    .select({
      token: backInStockSubscriptions.token,
      confirmedAt: backInStockSubscriptions.confirmedAt,
    })
    .from(backInStockSubscriptions)
    .where(
      and(
        eq(backInStockSubscriptions.variantId, input.variantId),
        eq(backInStockSubscriptions.email, email),
      ),
    )
    .get();
  return {
    ok: true,
    deduped: true,
    confirmed: !!row?.confirmedAt,
    token: row?.token ?? token,
  };
}

/**
 * Confirm a signup from its emailed link. Idempotent. Returns where to
 * send the visitor (locale + product slug), or null for an unknown token.
 */
export async function confirmBackInStock(
  d1: D1Database,
  token: string,
  now: Date = new Date(),
): Promise<{ locale: string; slug: string | null } | null> {
  if (!token) return null;
  await d1
    .prepare(
      `UPDATE back_in_stock_subscriptions SET confirmed_at = ?1
       WHERE token = ?2 AND confirmed_at IS NULL`,
    )
    .bind(now.toISOString(), token)
    .run();
  return subscriptionTarget(d1, token);
}

/**
 * One-click unsubscribe: deletes the row its token names. Idempotent —
 * an unknown or already-used token returns null.
 */
export async function unsubscribeBackInStock(
  d1: D1Database,
  token: string,
): Promise<{ locale: string; slug: string | null } | null> {
  if (!token) return null;
  const target = await subscriptionTarget(d1, token);
  if (!target) return null;
  await d1
    .prepare(`DELETE FROM back_in_stock_subscriptions WHERE token = ?1`)
    .bind(token)
    .run();
  return target;
}

async function subscriptionTarget(
  d1: D1Database,
  token: string,
): Promise<{ locale: string; slug: string | null } | null> {
  const row = await d1
    .prepare(
      `SELECT s.locale AS locale, p.slug AS slug
       FROM back_in_stock_subscriptions s
       LEFT JOIN shop_product_variants v ON v.id = s.variant_id
       LEFT JOIN shop_products p ON p.id = v.product_id
       WHERE s.token = ?1`,
    )
    .bind(token)
    .first<{ locale: string; slug: string | null }>();
  return row
    ? { locale: row.locale === "th" ? "th" : "en", slug: row.slug }
    : null;
}

/**
 * A row with no token was written by code from before 0039 (current code
 * always sets one), so it was taken without double opt-in. 0039 gave the
 * rows that existed then a token and confirmed them; this does the same
 * for rows the old code wrote after 0039 ran. Publish applies
 * migrations before the new Worker is live, and a rollback restores the
 * old code but not the schema. Without this they would never be mailed
 * and the unconfirmed-signup prune would delete them.
 *
 * Scoped to one variant's pending rows (indexed). Idempotent.
 */
export async function adoptLegacyBackInStock(
  d1: D1Database,
  variantId: string,
): Promise<number> {
  const res = await d1
    .prepare(
      `UPDATE back_in_stock_subscriptions
          SET confirmed_at = COALESCE(confirmed_at, created_at),
              token = lower(hex(randomblob(16)))
        WHERE variant_id = ?1 AND notified_at IS NULL AND token IS NULL`,
    )
    .bind(variantId)
    .run();
  return (res.meta as { changes?: number })?.changes ?? 0;
}

/**
 * Drop signups nobody confirmed within BIS_UNCONFIRMED_TTL_MS. Rows with
 * no token come from pre-0039 code and never had a confirmation step:
 * they are kept (adoptLegacyBackInStock confirms them).
 */
export async function pruneUnconfirmedBackInStock(
  d1: D1Database,
  now: Date = new Date(),
): Promise<number> {
  const cutoff = new Date(now.getTime() - BIS_UNCONFIRMED_TTL_MS).toISOString();
  const res = await d1
    .prepare(
      `DELETE FROM back_in_stock_subscriptions
       WHERE confirmed_at IS NULL AND notified_at IS NULL AND created_at < ?1
         AND token IS NOT NULL`,
    )
    .bind(cutoff)
    .run();
  return (res.meta as { changes?: number })?.changes ?? 0;
}

function siteLink(siteUrl: string, path: string): string {
  return `${siteUrl.replace(/\/+$/, "")}${path}`;
}

function unsubscribeUrl(siteUrl: string, token: string): string {
  return siteLink(
    siteUrl,
    `/api/shop/back-in-stock/unsubscribe?token=${encodeURIComponent(token)}`,
  );
}

/** Localized product title for a variant (falls back to en, then slug). */
async function productContext(
  d1: D1Database,
  variantId: string,
): Promise<{ slug: string; titleFor: (locale: string) => string } | null> {
  const db = drizzle(d1);
  const variantRow = await db
    .select({
      productId: shopProductVariants.productId,
      slug: shopProducts.slug,
    })
    .from(shopProductVariants)
    .innerJoin(shopProducts, eq(shopProducts.id, shopProductVariants.productId))
    .where(eq(shopProductVariants.id, variantId))
    .limit(1)
    .get();
  if (!variantRow) return null;
  const localizations = await db
    .select()
    .from(shopProductLocalizations)
    .where(eq(shopProductLocalizations.productId, variantRow.productId))
    .all();
  return {
    slug: variantRow.slug,
    titleFor: (locale: string) =>
      localizations.find((l) => l.locale === locale)?.title ??
      localizations.find((l) => l.locale === "en")?.title ??
      variantRow.slug,
  };
}

function buildConfirmHtml(
  locale: string,
  title: string,
  confirmUrl: string,
): string {
  const th = locale === "th";
  const heading = th
    ? "ยืนยันการรับแจ้งเตือนสินค้าเข้า"
    : "Confirm your back-in-stock alert";
  const body = th
    ? `กดปุ่มด้านล่างเพื่อรับอีเมลเมื่อ ${title} กลับมามีของ หากคุณไม่ได้ขอรับแจ้งเตือนนี้ ไม่ต้องทำอะไร เราจะไม่ส่งอีเมลถึงคุณอีก`
    : `Click below to get one email when ${title} is back in stock. If you didn't ask for this, ignore this email — we won't write again.`;
  const cta = th ? "ยืนยัน" : "Confirm";
  return `<!doctype html>
<html>
<body style="margin:0;padding:0;font-family:system-ui,-apple-system,sans-serif;background:#f7f7f7;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
    <tr><td align="center" style="padding:32px 12px;">
      <table role="presentation" width="480" cellpadding="0" cellspacing="0" style="max-width:480px;background:#fff;border-radius:8px;overflow:hidden;">
        <tr><td style="padding:24px 32px;">
          <h1 style="margin:0 0 8px;font-size:18px;">${escapeHtml(heading)}</h1>
          <p style="margin:0;color:#444;font-size:14px;">${escapeHtml(body)}</p>
        </td></tr>
        <tr><td style="padding:0 32px 32px;">
          <a href="${escapeHtml(confirmUrl)}" style="display:inline-block;background:#111;color:#fff;text-decoration:none;padding:10px 16px;border-radius:6px;font-size:14px;">${escapeHtml(cta)}</a>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;
}

/**
 * Mail the double-opt-in confirmation link. Best-effort: returns false
 * (never throws) when Resend is unconfigured or the send fails.
 */
export async function sendBackInStockConfirmation(
  env: ResendEnv & { DB?: D1Database },
  d1: D1Database,
  input: { variantId: string; email: string; locale?: string; token: string },
): Promise<boolean> {
  try {
    const apiKey = await resolveResendKey(env);
    if (!apiKey || !env.RESEND_FROM) return false;
    const ctx = await productContext(d1, input.variantId);
    if (!ctx) return false;
    const locale = input.locale === "th" ? "th" : "en";
    const title = ctx.titleFor(locale);
    const siteUrl = env.PUBLIC_SITE_URL ?? "";
    const confirmUrl = siteLink(
      siteUrl,
      `/api/shop/back-in-stock/confirm?token=${encodeURIComponent(input.token)}`,
    );
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        authorization: `Bearer ${apiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        from: env.RESEND_FROM,
        to: [input.email.trim().toLowerCase()],
        subject:
          locale === "th"
            ? `ยืนยันการแจ้งเตือน: ${title}`
            : `Confirm your alert for ${title}`,
        html: buildConfirmHtml(locale, title, confirmUrl),
      }),
    });
    return res.ok;
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn(
      "[shop.bis] confirmation mail failed:",
      err instanceof Error ? dbErrorMessage(err) : err,
    );
    return false;
  }
}

function buildRestockHtml(
  locale: string,
  title: string,
  productUrl: string,
  unsubUrl: string,
): string {
  const th = locale === "th";
  const heading = th ? "สินค้ากลับมาแล้ว!" : "Back in stock!";
  const body = th
    ? `${title} ที่คุณรอกลับมามีของแล้ว — สั่งซื้อได้เลยก่อนหมดอีกครั้ง`
    : `${title} is available again — grab it before it sells out.`;
  const cta = th ? "ดูสินค้า" : "View product";
  const unsub = th ? "ยกเลิกการรับแจ้งเตือน" : "Unsubscribe";
  return `<!doctype html>
<html>
<body style="margin:0;padding:0;font-family:system-ui,-apple-system,sans-serif;background:#f7f7f7;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
    <tr><td align="center" style="padding:32px 12px;">
      <table role="presentation" width="480" cellpadding="0" cellspacing="0" style="max-width:480px;background:#fff;border-radius:8px;overflow:hidden;">
        <tr><td style="padding:24px 32px;">
          <h1 style="margin:0 0 8px;font-size:18px;">${escapeHtml(heading)}</h1>
          <p style="margin:0;color:#444;font-size:14px;">${escapeHtml(body)}</p>
        </td></tr>
        <tr><td style="padding:0 32px 32px;">
          <a href="${escapeHtml(productUrl)}" style="display:inline-block;background:#111;color:#fff;text-decoration:none;padding:10px 16px;border-radius:6px;font-size:14px;">${escapeHtml(cta)}</a>
        </td></tr>
      </table>
      <p style="margin-top:16px;font-size:11px;color:#999;">
        <a href="${escapeHtml(unsubUrl)}" style="color:#999;">${escapeHtml(unsub)}</a>
      </p>
    </td></tr>
  </table>
</body>
</html>`;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

async function resolveResendKey(
  env: ResendEnv & { DB?: D1Database },
): Promise<string | undefined> {
  if (env.RESEND_API_KEY) return env.RESEND_API_KEY;
  if (!env.DB) return undefined;
  const { getSecret } = await import("$lib/server/secrets/service");
  return (
    (await getSecret(
      env as ResendEnv & { DB: D1Database },
      "RESEND_API_KEY",
    )) ?? undefined
  );
}

/**
 * Send restock mail for a variant. Called after an inventory write
 * that INCREASED on_hand. Best-effort by contract: returns the number
 * of subscribers processed, never throws into the admin action.
 *
 * Rows are marked notified in one batch UPDATE up front (notify-once),
 * then mailed individually; a failed send is logged and dropped.
 */
export async function notifyBackInStock(
  env: ResendEnv & { DB?: D1Database },
  d1: D1Database,
  variantId: string,
): Promise<number> {
  try {
    const db = drizzle(d1);
    await adoptLegacyBackInStock(d1, variantId);
    const pending = await db
      .select()
      .from(backInStockSubscriptions)
      .where(
        and(
          eq(backInStockSubscriptions.variantId, variantId),
          isNull(backInStockSubscriptions.notifiedAt),
          isNotNull(backInStockSubscriptions.confirmedAt),
        ),
      )
      .limit(BIS_NOTIFY_CAP)
      .all();
    if (pending.length === 0) return 0;

    // No mail transport → leave rows PENDING (they'll go out on the
    // first restock after Resend is configured) rather than burning
    // them unnotified.
    const apiKey = await resolveResendKey(env);
    if (!apiKey || !env.RESEND_FROM) return 0;

    // Mark BEFORE sending — a crash mid-batch re-mails nobody
    // (notify-once beats retry for marketing-adjacent mail).
    // The claim is conditional, so two restocks racing on the same
    // variant cannot both mail one subscriber.
    const now = new Date().toISOString();
    const claimed: typeof pending = [];
    for (const sub of pending) {
      const res = await d1
        .prepare(
          `UPDATE back_in_stock_subscriptions SET notified_at = ?1
           WHERE id = ?2 AND notified_at IS NULL`,
        )
        .bind(now, sub.id)
        .run();
      if (((res.meta as { changes?: number })?.changes ?? 0) > 0) {
        claimed.push(sub);
      }
    }

    // Product context for the mail — variant → product → localized title.
    const ctx = await productContext(d1, variantId);
    if (!ctx) return claimed.length;
    const siteUrl = env.PUBLIC_SITE_URL ?? "";

    for (const sub of claimed) {
      const locale = sub.locale === "th" ? "th" : "en";
      const title = ctx.titleFor(locale);
      const productUrl = siteLink(siteUrl, `/${locale}/products/${ctx.slug}`);
      const unsubUrl = sub.token ? unsubscribeUrl(siteUrl, sub.token) : null;
      const subject =
        locale === "th" ? `${title} กลับมามีของแล้ว` : `${title} is back in stock`;
      try {
        const res = await fetch("https://api.resend.com/emails", {
          method: "POST",
          headers: {
            authorization: `Bearer ${apiKey}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            from: env.RESEND_FROM,
            to: [sub.email],
            subject,
            html: buildRestockHtml(locale, title, productUrl, unsubUrl ?? ""),
            ...(unsubUrl
              ? {
                  headers: { "List-Unsubscribe": `<${unsubUrl}>` },
                }
              : {}),
          }),
        });
        if (!res.ok) {
          // eslint-disable-next-line no-console
          console.warn(
            `[shop.bis] Resend rejected restock mail to ${sub.email}: ${res.status}`,
          );
        }
      } catch (err) {
        // eslint-disable-next-line no-console
        console.warn(
          `[shop.bis] restock mail to ${sub.email} failed:`,
          err instanceof Error ? dbErrorMessage(err) : err,
        );
      }
    }
    return claimed.length;
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn(
      `[shop.bis] notifyBackInStock(${variantId}) failed:`,
      err instanceof Error ? dbErrorMessage(err) : err,
    );
    return 0;
  }
}
