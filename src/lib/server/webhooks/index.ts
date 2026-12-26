import { dbErrorMessage } from "$lib/db-error";
/**
 * Webhook dispatcher (v2.0d; durable delivery since #113).
 *
 * Fires registered webhooks on platform events. Best-effort for the
 * caller: a delivery failure NEVER breaks the action that triggered it.
 *
 * Each event gets one `webhook_deliveries` row per subscribed webhook,
 * updated in place on every attempt (status pending → succeeded | failed
 * | dead). The first attempt runs straight away; retries follow the
 * schedule in ./policy.ts and are run by `retryDueDeliveries()`, which
 * /api/webhooks/cron/retry calls on an external schedule (and, a few at
 * a time, every `dispatchEvent()` call, so sites without a scheduler
 * still retry while they have traffic).
 *
 * Headers on every attempt:
 *   X-Khaopad-Event       event name
 *   X-Khaopad-Event-Id    stable id of the event: the same on every retry,
 *                         every redelivery and every webhook. Dedupe on it.
 *   X-Khaopad-Delivery    fresh UUID per attempt (for request logs)
 *   X-Khaopad-Attempt     1-based attempt number of this delivery
 *   Khaopad-Signature     `t=<unix>,v1=<hex>`: HMAC-SHA256 of "<t>.<body>"
 *                         with the webhook's current secret, signed fresh
 *                         per attempt. Receivers should verify this one and
 *                         reject timestamps more than 5 minutes off
 *                         (see ./signature.ts).
 *   X-Khaopad-Signature   legacy `sha256=<hex>` HMAC of the raw body alone
 *                         (no timestamp, so it can be replayed). Kept for
 *                         receivers that have not moved to Khaopad-Signature.
 *
 * The body is fixed when the event fires and never changes between
 * attempts: `{ eventId, event, deliveredAt, data }` (`deliveredAt` is the
 * time the event fired, kept under its original name).
 *
 * Not covered: events are emitted after the triggering write commits, so
 * a crash between the two can still lose an event (no transactional
 * outbox yet).
 */
import type {
  ContentProvider,
  WebhookDeliveryRecord,
  WebhookDeliveryStatus,
  WebhookEvent,
  WebhookFormat,
  WebhookRecord,
} from "$lib/server/content/types";
import { validateWebhookUrl } from "./url";
import { eventV1Body, originConnectorOf } from "./event-v1";
import { KHAOPAD_SIGNATURE_HEADER, signatureHeaderV2 } from "./signature";
import { classifyResponse, nextState, type AttemptOutcome } from "./policy";

const REQUEST_TIMEOUT_MS = 5000;
/**
 * How long an attempt holds its claim on a row. Far longer than the
 * request timeout; if the Worker dies mid-attempt, the sweep takes the
 * row over once this lapses.
 */
const CLAIM_LEASE_MS = 2 * 60_000;
/** Due deliveries each `dispatchEvent()` call retries on the side. */
const OPPORTUNISTIC_RETRIES = 3;
/** Parallel attempts within one sweep. */
const SWEEP_CONCURRENCY = 5;
/** Stored response excerpt, in characters. */
const EXCERPT_CHARS = 256;
/** Most bytes read from a receiver's response body. */
const MAX_RESPONSE_BYTES = 4096;

/**
 * Read at most `MAX_RESPONSE_BYTES` of a response body as text, then
 * cancel the rest, so a huge or endless body costs nothing.
 */
async function readExcerpt(res: Response): Promise<string | null> {
  if (!res.body) return null;
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < MAX_RESPONSE_BYTES) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    reader.cancel().catch(() => {});
  }
  const bytes = new Uint8Array(Math.min(total, MAX_RESPONSE_BYTES));
  let offset = 0;
  for (const c of chunks) {
    const take = Math.min(c.byteLength, bytes.length - offset);
    bytes.set(c.subarray(0, take), offset);
    offset += take;
    if (offset >= bytes.length) break;
  }
  const text = new TextDecoder()
    .decode(bytes)
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "");
  return text.slice(0, EXCERPT_CHARS) || null;
}

export interface DispatchOptions {
  /** Event name. */
  event: WebhookEvent;
  /** Plain JSON-serializable payload — the dispatcher serializes. */
  payload: Record<string, unknown>;
  /** Event id; generated when omitted. */
  eventId?: string;
}

/**
 * Fan out an event to every enabled webhook subscribed to it.
 * Returns the count of webhooks attempted (not delivered — failures
 * still count). Promise resolves once the first attempts complete; the
 * caller should await this when it can spare the round-trip, or run
 * it after the response with `background(platform, dispatchEvent(...))`
 * ($lib/server/background), which keeps it alive under `waitUntil`. A
 * bare `void dispatchEvent(...)` can be cancelled by the Workers runtime
 * once the response is sent; the delivery row then stays pending and
 * the retry sweep picks it up when its claim lapses.
 */
export async function dispatchEvent(
  content: ContentProvider,
  opts: DispatchOptions,
): Promise<number> {
  let webhooks: WebhookRecord[];
  try {
    webhooks = await content.listWebhooksByEvent(opts.event);
  } catch {
    return 0;
  }
  // No echo: an event a connector caused is never sent back to it.
  const origin = originConnectorOf(opts.payload);
  webhooks = webhooks.filter(
    (wh) => !(wh.connectorId && wh.connectorId === origin),
  );
  if (webhooks.length > 0) {
    const eventId =
      opts.eventId ?? `evt_${crypto.randomUUID().replace(/-/g, "")}`;
    const createdAt = new Date().toISOString();
    const bodies = new Map<string, string>();
    const bodyFor = (format: WebhookFormat) => {
      let b = bodies.get(format);
      if (!b) {
        b = JSON.stringify(
          format === "event_v1"
            ? eventV1Body(opts.event, eventId, createdAt, opts.payload)
            : {
                eventId,
                event: opts.event,
                deliveredAt: createdAt,
                data: opts.payload,
              },
        );
        bodies.set(format, b);
      }
      return b;
    };
    // Fan out in parallel — webhooks are independent; one slow receiver
    // shouldn't block others.
    await Promise.all(
      webhooks.map((wh) =>
        deliverNew(
          content,
          wh,
          opts.event,
          eventId,
          bodyFor(wh.format ?? "legacy"),
        ),
      ),
    );
  }
  // Piggyback a few due retries, so retries still happen on a site that
  // has not scheduled /api/webhooks/cron/retry.
  try {
    await retryDueDeliveries(content, { limit: OPPORTUNISTIC_RETRIES });
  } catch {
    // ignore: the sweep endpoint retries them later
  }
  return webhooks.length;
}

/**
 * Send one event to one webhook (e.g. a connector's `ping` after
 * pairing), with the same durable delivery and retries as a fan-out.
 */
export async function deliverToWebhook(
  content: ContentProvider,
  webhook: WebhookRecord,
  event: WebhookEvent,
  payload: Record<string, unknown>,
): Promise<void> {
  const eventId = `evt_${crypto.randomUUID().replace(/-/g, "")}`;
  const createdAt = new Date().toISOString();
  const body = JSON.stringify(
    (webhook.format ?? "legacy") === "event_v1"
      ? eventV1Body(event, eventId, createdAt, payload)
      : { eventId, event, deliveredAt: createdAt, data: payload },
  );
  await deliverNew(content, webhook, event, eventId, body);
}

async function deliverNew(
  content: ContentProvider,
  webhook: WebhookRecord,
  event: WebhookEvent,
  eventId: string,
  body: string,
): Promise<void> {
  let delivery: WebhookDeliveryRecord;
  try {
    delivery = await content.createWebhookDelivery({
      webhookId: webhook.id,
      event,
      eventId,
      payload: body,
      nextAttemptAt: new Date(Date.now() + CLAIM_LEASE_MS).toISOString(),
    });
  } catch {
    // No row (database unavailable): still make the one attempt, as the
    // dispatcher always has, but nothing will retry it.
    await sendOnce(webhook, { event, eventId, payload: body, attempt: 1 });
    return;
  }
  await runAttempt(content, delivery, webhook);
}

export interface AttemptOptions {
  /** Clock for scheduling, in ms. Defaults to `Date.now()`. */
  now?: number;
}

/**
 * Make the next attempt on a delivery this caller has claimed (status
 * pending, `next_attempt_at` set to its lease), and store the outcome.
 * Returns the resulting status.
 */
export async function attemptDelivery(
  content: ContentProvider,
  delivery: WebhookDeliveryRecord,
  opts: AttemptOptions = {},
): Promise<WebhookDeliveryStatus> {
  const webhook = await content.getWebhook(delivery.webhookId);
  return runAttempt(content, delivery, webhook, opts);
}

async function runAttempt(
  content: ContentProvider,
  delivery: WebhookDeliveryRecord,
  webhook: WebhookRecord | null,
  opts: AttemptOptions = {},
): Promise<WebhookDeliveryStatus> {
  const attempt = delivery.attempt + 1;
  const result: SendResult =
    !webhook || !webhook.enabled
      ? {
          outcome: { kind: "permanent" },
          responseStatus: null,
          responseExcerpt: `Not delivered: ${webhook ? "webhook is disabled" : "webhook no longer exists"}.`,
          durationMs: 0,
        }
      : await sendOnce(webhook, {
          event: delivery.event,
          eventId: delivery.eventId,
          payload: delivery.payload,
          attempt,
        });
  const now = opts.now ?? Date.now();
  const next = nextState(attempt, result.outcome, now);
  // Best-effort write — a missing outcome leaves the row pending, and
  // the sweep retries it once the claim lapses.
  try {
    await content.finishWebhookDeliveryAttempt(delivery.id, {
      status: next.status,
      attempt,
      nextAttemptAt: next.nextAttemptAt,
      responseStatus: result.responseStatus,
      responseExcerpt: result.responseExcerpt,
      durationMs: result.durationMs,
    });
  } catch {
    // ignore
  }
  return next.status;
}

export interface RetrySweepResult {
  /** Due rows found. */
  due: number;
  /** Rows this sweep claimed and attempted. */
  attempted: number;
  succeeded: number;
  /** Still pending, with a later next attempt. */
  retrying: number;
  failed: number;
  dead: number;
}

/**
 * Retry every pending delivery that is due, up to `limit`. Each row is
 * claimed with a compare-and-set first, so overlapping sweeps (or a
 * sweep and a `dispatchEvent()` piggyback) never send the same attempt
 * twice.
 */
export async function retryDueDeliveries(
  content: ContentProvider,
  opts: { limit?: number; now?: number } = {},
): Promise<RetrySweepResult> {
  const now = opts.now ?? Date.now();
  const result: RetrySweepResult = {
    due: 0,
    attempted: 0,
    succeeded: 0,
    retrying: 0,
    failed: 0,
    dead: 0,
  };
  const due = await content.listDueWebhookDeliveries(
    new Date(now).toISOString(),
    opts.limit ?? 25,
  );
  result.due = due.length;
  const lease = new Date(now + CLAIM_LEASE_MS).toISOString();
  for (let i = 0; i < due.length; i += SWEEP_CONCURRENCY) {
    const chunk = due.slice(i, i + SWEEP_CONCURRENCY);
    const statuses = await Promise.all(
      chunk.map(async (d) => {
        if (!d.nextAttemptAt) return null;
        const won = await content.claimWebhookDelivery(
          d.id,
          d.nextAttemptAt,
          lease,
        );
        if (!won) return null;
        return attemptDelivery(content, d, { now });
      }),
    );
    for (const s of statuses) {
      if (!s) continue;
      result.attempted++;
      if (s === "succeeded") result.succeeded++;
      else if (s === "pending") result.retrying++;
      else if (s === "failed") result.failed++;
      else result.dead++;
    }
  }
  return result;
}

export type RedeliverResult =
  | { ok: true; deliveryId: string; status: WebhookDeliveryStatus }
  | { ok: false; reason: "not_found" | "pending" };

/**
 * Operator action from /admin/webhooks. Same event id and body as the
 * original, attempted now:
 *  - a `failed` or `dead` delivery goes back to pending with a fresh
 *    retry budget ("Retry now");
 *  - a `succeeded` delivery is sent again as a new delivery row, so the
 *    original success stays on record ("Redeliver");
 *  - a `pending` one is refused: it is already queued.
 */
export async function redeliver(
  content: ContentProvider,
  id: string,
): Promise<RedeliverResult> {
  const original = await content.getWebhookDelivery(id);
  if (!original) return { ok: false, reason: "not_found" };
  if (original.status === "pending") return { ok: false, reason: "pending" };
  const lease = new Date(Date.now() + CLAIM_LEASE_MS).toISOString();
  const delivery =
    original.status === "succeeded"
      ? await content.createWebhookDelivery({
          webhookId: original.webhookId,
          event: original.event,
          eventId: original.eventId,
          payload: original.payload,
          nextAttemptAt: lease,
        })
      : await content.requeueWebhookDelivery(original.id, lease);
  // Lost a race with another requeue: that one is already in flight.
  if (!delivery) return { ok: false, reason: "pending" };
  const status = await attemptDelivery(content, delivery);
  return { ok: true, deliveryId: delivery.id, status };
}

interface SendResult {
  outcome: AttemptOutcome;
  responseStatus: number | null;
  responseExcerpt: string | null;
  durationMs: number;
}

/** One HTTP attempt. Never throws. */
async function sendOnce(
  webhook: WebhookRecord,
  d: { event: WebhookEvent; eventId: string; payload: string; attempt: number },
): Promise<SendResult> {
  // Re-checked on every attempt: rows stored before validation existed
  // (or edited outside the admin form) must not reach a refused host.
  // Plain http stays allowed here so pre-existing http receivers keep
  // working; the admin form only accepts https for new or edited rows.
  const target = validateWebhookUrl(webhook.url, { allowHttp: true });
  if (!target.ok) {
    return {
      outcome: { kind: "permanent" },
      responseStatus: null,
      responseExcerpt: `Not delivered: ${target.error}`,
      durationMs: 0,
    };
  }

  const t0 = Date.now();
  let responseStatus: number | null = null;
  // Assigned in every code path below; no initializer to satisfy
  // no-useless-assignment.
  let responseExcerpt: string | null;
  let outcome: AttemptOutcome;
  try {
    const signature = await sign(webhook.secret, d.payload);
    const signatureV2 = await signatureHeaderV2(webhook.secret, d.payload);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
    let res: Response;
    try {
      res = await fetch(target.url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "User-Agent": "Khaopad-Webhook/1",
          "X-Khaopad-Event": d.event,
          "X-Khaopad-Event-Id": d.eventId,
          "X-Khaopad-Delivery": crypto.randomUUID(),
          "X-Khaopad-Attempt": String(d.attempt),
          [KHAOPAD_SIGNATURE_HEADER]: signatureV2,
          "X-Khaopad-Signature": `sha256=${signature}`,
        },
        body: d.payload,
        signal: ctrl.signal,
        // Never follow a redirect: it would carry the signed payload to a
        // URL nobody validated, and the excerpt below would reflect that
        // URL's response into the CMS. A 3xx is a failed delivery.
        redirect: "manual",
      });
    } finally {
      clearTimeout(timer);
    }
    responseStatus = res.status;
    if (res.status >= 300 && res.status < 400) {
      res.body?.cancel().catch(() => {});
      responseExcerpt =
        "Redirect not followed: webhook receivers must answer directly.";
    } else {
      // First bytes of the body for debugging, with memory and
      // bandwidth bounded.
      try {
        responseExcerpt = await readExcerpt(res);
      } catch {
        responseExcerpt = null;
      }
    }
    outcome = classifyResponse(
      res.status,
      res.headers.get("retry-after"),
      Date.now(),
    );
  } catch (err) {
    // No answer at all (DNS, TLS, reset, timeout): retryable.
    responseExcerpt =
      err instanceof Error ? dbErrorMessage(err).slice(0, 256) : null;
    outcome = { kind: "retryable" };
  }
  return {
    outcome,
    responseStatus,
    responseExcerpt,
    durationMs: Date.now() - t0,
  };
}

async function sign(secret: string, body: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(body));
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}
