/**
 * Server-side purchase conversions (consent-gated).
 *
 * Browser pixels under-count (ITP, ad blockers), so the paid order is
 * also sent from the server to Meta Conversions API, the GA4
 * Measurement Protocol and the TikTok Events API, with the SAME event id
 * the browser pixel used (`purchaseEventId`), so each platform counts
 * the purchase once.
 *
 * Consent rules, from the order's checkout snapshot
 * (`shop_orders.marketing_consent_json`, PDPA consent v2):
 *  - no analytics and no marketing consent → no outbox row, nothing sent;
 *  - GA4 needs `analytics` and gets no personal data;
 *  - Meta and TikTok need `marketing`, and only then receive the SHA-256
 *    of the normalised email and phone, the pixel cookies, IP and UA.
 *
 * Flow: checkout start enqueues a `conversion_outbox` row
 * (`enqueuePurchaseConversion`); once the order is paid,
 * `flushConversions` sends it. Flushes run in the background
 * (`waitUntil`) after a payment webhook settles an order, when the buyer
 * opens the order page, and from the cron sweep, so payment confirmation
 * never waits on an ad platform. Failures retry with backoff.
 *
 * LINE Tag runs in the browser only: the LINE Conversion API endpoint
 * was not verified for this release (see docs/DEPLOYMENT.md).
 */
import { nanoid } from "nanoid";
import { sha256Hex } from "$lib/server/consent";
import {
  parseOrderConsent,
  type OrderConsentSnapshot,
} from "$lib/server/consent/order";
import {
  catalogItemId,
  pixelConfigFromSettings,
  purchaseEventId,
  satangToMajor,
  type PixelConfig,
} from "$lib/marketing/pixels";

export type ServerDestination = "meta" | "ga4" | "tiktok";

export const DEFAULT_META_GRAPH_VERSION = "v27.0";
const MAX_ATTEMPTS = 6;
/** An order still unpaid after this long will never convert. */
const UNPAID_GIVE_UP_MS = 7 * 24 * 60 * 60 * 1000;

export interface ConversionSecrets {
  metaToken?: string;
  metaTestEventCode?: string;
  metaGraphVersion?: string;
  tiktokToken?: string;
  ga4ApiSecret?: string;
}

export function conversionSecrets(
  env: Partial<
    Record<
      | "META_CAPI_TOKEN"
      | "META_TEST_EVENT_CODE"
      | "META_GRAPH_VERSION"
      | "TIKTOK_EVENTS_TOKEN"
      | "GA4_API_SECRET",
      string | undefined
    >
  >,
): ConversionSecrets {
  return {
    metaToken: env.META_CAPI_TOKEN || undefined,
    metaTestEventCode: env.META_TEST_EVENT_CODE || undefined,
    metaGraphVersion: /^v\d{1,3}\.\d$/.test(env.META_GRAPH_VERSION ?? "")
      ? env.META_GRAPH_VERSION
      : undefined,
    tiktokToken: env.TIKTOK_EVENTS_TOKEN || undefined,
    ga4ApiSecret: env.GA4_API_SECRET || undefined,
  };
}

/** Browser identifiers captured at checkout (consent-dependent). */
export interface ConversionContext {
  /** GA client id from the `_ga` cookie (analytics consent). */
  gaClientId?: string;
  /** Meta `_fbp` / `_fbc` cookies (marketing consent). */
  fbp?: string;
  fbc?: string;
  /** TikTok `_ttp` cookie (marketing consent). */
  ttp?: string;
  /** Marketing consent only. */
  ip?: string;
  userAgent?: string;
  /** Page the order was placed from (origin + path, no query). */
  sourceUrl?: string;
}

interface CookieReader {
  get(name: string): string | undefined;
}

const COOKIE_VALUE = /^[A-Za-z0-9._-]{1,200}$/;

/**
 * Build the context for the outbox row. Returns null when the buyer
 * granted neither analytics nor marketing: then nothing is queued.
 */
export function captureConversionContext(
  snapshot: OrderConsentSnapshot,
  cookies: CookieReader,
  request: { headers: Headers },
  sourceUrl: string,
): ConversionContext | null {
  const { analytics, marketing } = snapshot.purposes;
  if (!analytics && !marketing) return null;
  const cookie = (name: string) => {
    const v = cookies.get(name);
    return v && COOKIE_VALUE.test(v) ? v : undefined;
  };
  const ctx: ConversionContext = { sourceUrl };
  if (analytics) {
    // `_ga` = GA1.1.<random>.<timestamp>; the client id is the last two parts.
    const ga = cookie("_ga")?.split(".");
    if (ga && ga.length >= 4) ctx.gaClientId = ga.slice(-2).join(".");
  }
  if (marketing) {
    ctx.fbp = cookie("_fbp");
    ctx.fbc = cookie("_fbc");
    ctx.ttp = cookie("_ttp");
    ctx.ip =
      request.headers.get("cf-connecting-ip") ??
      request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
      undefined;
    ctx.userAgent = request.headers.get("user-agent")?.slice(0, 512);
  }
  return ctx;
}

/** Queue the purchase conversion for an order (idempotent per order). */
export async function enqueuePurchaseConversion(
  d1: D1Database,
  input: {
    orderId: string;
    orderNumber: string;
    context: ConversionContext | null;
    now?: Date;
  },
): Promise<boolean> {
  if (!input.context) return false;
  const now = (input.now ?? new Date()).toISOString();
  const res = await d1
    .prepare(
      `INSERT INTO conversion_outbox
         (id, order_id, event_name, event_id, context_json, status, attempts, created_at, updated_at)
       VALUES (?1, ?2, 'purchase', ?3, ?4, 'pending', 0, ?5, ?5)
       ON CONFLICT (order_id, event_name) DO NOTHING`,
    )
    .bind(
      nanoid(),
      input.orderId,
      purchaseEventId(input.orderNumber),
      JSON.stringify(input.context),
      now,
    )
    .run();
  return Number(res.meta?.changes ?? 0) > 0;
}

// ─── Payload building (pure) ────────────────────────────────

/** Catalog item id of an order line: same rule as the product feeds. */
function itemIdOf(i: { variantId: string; sku?: string | null }): string {
  return catalogItemId({ sku: i.sku, id: i.variantId });
}

export interface ConversionOrder {
  id: string;
  orderNumber: string;
  email: string;
  phone: string | null;
  currency: string;
  totalSatang: number;
  paidAt: string;
  items: Array<{
    variantId: string;
    /** SKU at order time; with the variant id it gives the catalog id. */
    sku?: string | null;
    title: string;
    priceSatang: number;
    quantity: number;
  }>;
}

export interface ConversionRequest {
  destination: ServerDestination;
  url: string;
  init: RequestInit;
}

export function normalizeEmailForHash(email: string): string {
  return email.trim().toLowerCase();
}

/**
 * Digits with country code, no "+" (Meta's format). A Thai national
 * number ("081 234 5678") becomes 66812345678. Null when unusable.
 */
export function normalizePhoneForHash(
  raw: string | null | undefined,
): string | null {
  if (!raw) return null;
  const hasPlus = raw.trim().startsWith("+");
  let digits = raw.replace(/\D/g, "");
  if (!digits) return null;
  if (!hasPlus && digits.startsWith("0") && digits.length === 10) {
    digits = `66${digits.slice(1)}`;
  }
  return digits.length >= 8 && digits.length <= 15 ? digits : null;
}

export async function buildPurchaseRequests(input: {
  order: ConversionOrder;
  consent: OrderConsentSnapshot;
  context: ConversionContext;
  config: PixelConfig;
  secrets: ConversionSecrets;
  eventId: string;
}): Promise<ConversionRequest[]> {
  const { order, consent, context, config, secrets, eventId } = input;
  const out: ConversionRequest[] = [];
  const value = satangToMajor(order.totalSatang);
  const eventTime = Math.floor(Date.parse(order.paidAt) / 1000);

  if (consent.purposes.analytics && config.ga4 && secrets.ga4ApiSecret) {
    // No personal data. Without the browser's client id a stable
    // pseudonymous one is derived from the order (GA requires one).
    const clientId =
      context.gaClientId ??
      `${parseInt((await sha256Hex(order.id)).slice(0, 8), 16)}.${eventTime}`;
    const qs = new URLSearchParams({
      measurement_id: config.ga4,
      api_secret: secrets.ga4ApiSecret,
    });
    out.push({
      destination: "ga4",
      url: `https://www.google-analytics.com/mp/collect?${qs}`,
      init: {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          client_id: clientId,
          timestamp_micros: eventTime * 1_000_000,
          events: [
            {
              name: "purchase",
              params: {
                // GA4 de-duplicates purchases by transaction_id.
                transaction_id: order.orderNumber,
                event_id: eventId,
                currency: order.currency,
                value,
                items: order.items.map((i) => ({
                  item_id: itemIdOf(i),
                  item_name: i.title,
                  price: satangToMajor(i.priceSatang),
                  quantity: i.quantity,
                })),
              },
            },
          ],
        }),
      },
    });
  }

  if (!consent.purposes.marketing) return out;

  const em = await sha256Hex(normalizeEmailForHash(order.email));
  const phone = normalizePhoneForHash(order.phone);
  const ph = phone ? await sha256Hex(phone) : null;

  if (config.meta && secrets.metaToken) {
    const version = secrets.metaGraphVersion ?? DEFAULT_META_GRAPH_VERSION;
    const userData: Record<string, unknown> = { em: [em] };
    if (ph) userData.ph = [ph];
    if (context.ip) userData.client_ip_address = context.ip;
    if (context.userAgent) userData.client_user_agent = context.userAgent;
    if (context.fbp) userData.fbp = context.fbp;
    if (context.fbc) userData.fbc = context.fbc;
    const body: Record<string, unknown> = {
      data: [
        {
          event_name: "Purchase",
          event_time: eventTime,
          event_id: eventId,
          action_source: "website",
          ...(context.sourceUrl ? { event_source_url: context.sourceUrl } : {}),
          user_data: userData,
          custom_data: {
            currency: order.currency,
            value,
            order_id: order.orderNumber,
            content_type: "product",
            content_ids: order.items.map(itemIdOf),
            contents: order.items.map((i) => ({
              id: itemIdOf(i),
              quantity: i.quantity,
              item_price: satangToMajor(i.priceSatang),
            })),
          },
        },
      ],
    };
    if (secrets.metaTestEventCode)
      body.test_event_code = secrets.metaTestEventCode;
    out.push({
      destination: "meta",
      url: `https://graph.facebook.com/${version}/${encodeURIComponent(config.meta)}/events?access_token=${encodeURIComponent(secrets.metaToken)}`,
      init: {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      },
    });
  }

  if (config.tiktok && secrets.tiktokToken) {
    // TikTok hashes the E.164 form, with the "+".
    const tiktokPhone = phone ? await sha256Hex(`+${phone}`) : null;
    const user: Record<string, unknown> = { email: em };
    if (tiktokPhone) user.phone = tiktokPhone;
    if (context.ttp) user.ttp = context.ttp;
    if (context.ip) user.ip = context.ip;
    if (context.userAgent) user.user_agent = context.userAgent;
    out.push({
      destination: "tiktok",
      url: "https://business-api.tiktok.com/open_api/v1.3/event/track/",
      init: {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Access-Token": secrets.tiktokToken,
        },
        body: JSON.stringify({
          event_source: "web",
          event_source_id: config.tiktok,
          data: [
            {
              event: "CompletePayment",
              event_time: eventTime,
              event_id: eventId,
              user,
              ...(context.sourceUrl
                ? { page: { url: context.sourceUrl } }
                : {}),
              properties: {
                currency: order.currency,
                value,
                order_id: order.orderNumber,
                content_type: "product",
                contents: order.items.map((i) => ({
                  content_id: itemIdOf(i),
                  content_name: i.title,
                  price: satangToMajor(i.priceSatang),
                  quantity: i.quantity,
                })),
              },
            },
          ],
        }),
      },
    });
  }
  return out;
}

// ─── Flush ──────────────────────────────────────────────────

type DestResult = { ok: boolean; status?: number; error?: string; at: string };

interface OutboxRow {
  id: string;
  order_id: string;
  event_id: string;
  context_json: string | null;
  attempts: number;
  results_json: string | null;
  financial_status: string;
  paid_at: string | null;
  created_at: string;
}

export interface FlushEnv {
  DB: D1Database;
  META_CAPI_TOKEN?: string;
  META_TEST_EVENT_CODE?: string;
  META_GRAPH_VERSION?: string;
  TIKTOK_EVENTS_TOKEN?: string;
  GA4_API_SECRET?: string;
}

export interface FlushResult {
  sent: number;
  skipped: number;
  retried: number;
  failed: number;
}

function backoffMs(attempt: number): number {
  return Math.min(6 * 60 * 60 * 1000, 60_000 * 2 ** Math.max(0, attempt - 1));
}

async function loadPixelSettings(d1: D1Database): Promise<PixelConfig> {
  const res = await d1
    .prepare("SELECT key, value FROM site_settings WHERE key LIKE 'pixel%'")
    .all<{ key: string; value: string }>();
  const s: Record<string, unknown> = {};
  for (const r of res.results ?? []) {
    try {
      s[r.key] = JSON.parse(r.value);
    } catch {
      s[r.key] = r.value;
    }
  }
  return pixelConfigFromSettings(s);
}

async function loadOrder(
  d1: D1Database,
  orderId: string,
): Promise<{ order: ConversionOrder; consentJson: string | null } | null> {
  const o = await d1
    .prepare(
      `SELECT id, order_number, email, total_satang, paid_at, shipping_address_json,
              billing_address_json, marketing_consent_json
         FROM shop_orders WHERE id = ?1`,
    )
    .bind(orderId)
    .first<Record<string, unknown>>();
  if (!o) return null;
  const items = await d1
    .prepare(
      `SELECT variant_id, sku_snapshot, title_snapshot, price_snapshot_satang, quantity
         FROM shop_order_items WHERE order_id = ?1`,
    )
    .bind(orderId)
    .all<Record<string, unknown>>();
  const phoneOf = (json: unknown) => {
    try {
      const a = JSON.parse(String(json ?? "null")) as {
        phone?: unknown;
      } | null;
      return typeof a?.phone === "string" ? a.phone : null;
    } catch {
      return null;
    }
  };
  return {
    consentJson: (o.marketing_consent_json as string | null) ?? null,
    order: {
      id: String(o.id),
      orderNumber: String(o.order_number),
      email: String(o.email),
      phone:
        phoneOf(o.shipping_address_json) ?? phoneOf(o.billing_address_json),
      currency: "THB",
      totalSatang: Number(o.total_satang),
      paidAt: String(o.paid_at ?? new Date().toISOString()),
      items: (items.results ?? []).map((i) => ({
        variantId: String(i.variant_id),
        sku: (i.sku_snapshot as string | null) ?? null,
        title: String(i.title_snapshot ?? ""),
        priceSatang: Number(i.price_snapshot_satang),
        quantity: Number(i.quantity),
      })),
    },
  };
}

/**
 * Send due conversions. `orderId` limits the flush to one order (used
 * right after it is paid). Never throws; returns counts.
 */
export async function flushConversions(
  env: FlushEnv,
  opts: {
    orderId?: string;
    limit?: number;
    now?: Date;
    fetch?: typeof fetch;
  } = {},
): Promise<FlushResult> {
  const result: FlushResult = { sent: 0, skipped: 0, retried: 0, failed: 0 };
  const now = opts.now ?? new Date();
  const nowIso = now.toISOString();
  const doFetch = opts.fetch ?? fetch;
  try {
    const rows = await env.DB.prepare(
      `SELECT c.id, c.order_id, c.event_id, c.context_json, c.attempts, c.results_json,
              o.financial_status, o.paid_at, c.created_at
         FROM conversion_outbox c JOIN shop_orders o ON o.id = c.order_id
        WHERE c.status = 'pending'
          AND (c.next_attempt_at IS NULL OR c.next_attempt_at <= ?1)
          ${opts.orderId ? "AND c.order_id = ?2" : ""}
        ORDER BY c.created_at LIMIT ${Math.max(1, Math.min(opts.limit ?? 25, 100))}`,
    )
      .bind(...(opts.orderId ? [nowIso, opts.orderId] : [nowIso]))
      .all<OutboxRow>();
    if (!rows.results?.length) return result;

    const config = await loadPixelSettings(env.DB);
    const secrets = conversionSecrets(env);

    for (const row of rows.results) {
      const finish = async (
        status: "sent" | "skipped" | "failed" | "pending",
        fields: {
          results?: Record<string, DestResult>;
          error?: string;
          next?: string | null;
        },
      ) => {
        await env.DB.prepare(
          `UPDATE conversion_outbox
              SET status = ?2, results_json = ?3, last_error = ?4, next_attempt_at = ?5, updated_at = ?6,
                  -- IP, UA and cookies are only kept until the row is done.
                  context_json = CASE WHEN ?2 = 'pending' THEN context_json ELSE NULL END
            WHERE id = ?1`,
        )
          .bind(
            row.id,
            status,
            fields.results ? JSON.stringify(fields.results) : row.results_json,
            fields.error ?? null,
            fields.next ?? null,
            nowIso,
          )
          .run();
      };

      const paid = row.paid_at && row.financial_status !== "pending";
      if (!paid) {
        if (
          row.financial_status === "cancelled" ||
          now.getTime() - Date.parse(row.created_at) > UNPAID_GIVE_UP_MS
        ) {
          await finish("skipped", { error: "order not paid" });
          result.skipped++;
        }
        continue; // still waiting for payment
      }

      // Claim: bump attempts and lease the row so a concurrent flush skips it.
      const lease = new Date(now.getTime() + 5 * 60_000).toISOString();
      const claim = await env.DB.prepare(
        `UPDATE conversion_outbox SET attempts = attempts + 1, next_attempt_at = ?2
          WHERE id = ?1 AND status = 'pending' AND (next_attempt_at IS NULL OR next_attempt_at <= ?3)`,
      )
        .bind(row.id, lease, nowIso)
        .run();
      if (Number(claim.meta?.changes ?? 0) === 0) continue;
      const attempt = row.attempts + 1;

      const loaded = await loadOrder(env.DB, row.order_id);
      const consent = parseOrderConsent(loaded?.consentJson);
      // Re-check consent at send time: no snapshot, no send.
      if (
        !loaded ||
        !consent ||
        (!consent.purposes.analytics && !consent.purposes.marketing)
      ) {
        await finish("skipped", { error: "no consent" });
        result.skipped++;
        continue;
      }
      let context: ConversionContext = {};
      try {
        context = JSON.parse(row.context_json ?? "{}") as ConversionContext;
      } catch {
        /* empty context */
      }
      const previous = (() => {
        try {
          return JSON.parse(row.results_json ?? "{}") as Record<
            string,
            DestResult
          >;
        } catch {
          return {};
        }
      })();
      const requests = (
        await buildPurchaseRequests({
          order: loaded.order,
          consent,
          context,
          config,
          secrets,
          eventId: row.event_id,
        })
      ).filter((r) => !previous[r.destination]?.ok);
      if (requests.length === 0 && Object.keys(previous).length === 0) {
        await finish("skipped", { error: "no destination configured" });
        result.skipped++;
        continue;
      }
      const results = { ...previous };
      for (const req of requests) {
        try {
          const res = await doFetch(req.url, {
            ...req.init,
            signal: AbortSignal.timeout(10_000),
          });
          results[req.destination] = {
            ok: res.ok,
            status: res.status,
            ...(res.ok
              ? {}
              : { error: (await res.text().catch(() => "")).slice(0, 300) }),
            at: nowIso,
          };
        } catch (err) {
          results[req.destination] = {
            ok: false,
            error:
              err instanceof Error ? err.message.slice(0, 300) : "fetch failed",
            at: nowIso,
          };
        }
      }
      const failures = Object.entries(results).filter(([, r]) => !r.ok);
      if (failures.length === 0) {
        await finish("sent", { results });
        result.sent++;
      } else if (attempt >= MAX_ATTEMPTS) {
        await finish("failed", {
          results,
          error: failures.map(([d]) => d).join(","),
        });
        result.failed++;
      } else {
        await finish("pending", {
          results,
          error: failures.map(([d]) => d).join(","),
          next: new Date(now.getTime() + backoffMs(attempt)).toISOString(),
        });
        result.retried++;
      }
    }
  } catch (err) {
    console.warn(
      "[conversions] flush failed:",
      err instanceof Error ? err.message : err,
    );
  }
  return result;
}
