/**
 * Cross-channel single-use codes (promotions contract §7): the calls
 * Khao Pad makes to Tonbab's promotions API for a `redemption_scope:
 * "global"` code.
 *
 *   reserve  at checkout start, after the local atomic reservation
 *   commit   when the order is paid            (sync job, retried)
 *   release  when the order is cancelled or expires (sync job, retried)
 *
 * Every call carries `Authorization: Bearer <token>` (issued by Tonbab
 * at activation, stored encrypted as TONBAB_PROMOTIONS_TOKEN), an
 * `Idempotency-Key`, and `Khaopad-Signature` (v2, the connector's webhook
 * secret over the exact body). Reserve has a 1.5 s budget; Tonbab
 * unreachable means the code is refused (fail closed): a global code is
 * only good when its one count across channels can be checked.
 */
import { getSecret } from "$lib/server/secrets/service";
import { signatureHeaderV2 } from "$lib/server/webhooks/signature";
import type { ContentProvider } from "$lib/server/content/types";
import type { ConnectorRecord } from "./types";

export const PROMOTIONS_TOKEN_SECRET = "TONBAB_PROMOTIONS_TOKEN";
export const RESERVE_TIMEOUT_MS = 1500;
export const FOLLOW_UP_TIMEOUT_MS = 5000;

export type CentralConfig = {
  connectorId: string;
  baseUrl: string;
  token: string;
  signingSecret: string | null;
  channelStoreId: string | null;
};

/** null when the connector hasn't given a promotions API (no §7 then). */
export async function centralConfig(
  env: App.Platform["env"],
  content: Pick<ContentProvider, "getWebhook">,
  connector: ConnectorRecord,
): Promise<CentralConfig | null> {
  const cfg = connector.config as {
    promotions_api?: { base_url?: string };
    tonbab?: { channel_store_id?: string | null };
  };
  const baseUrl = cfg.promotions_api?.base_url;
  if (!baseUrl) return null;
  const token = await getSecret(env, PROMOTIONS_TOKEN_SECRET);
  if (!token) return null;
  const webhook = connector.webhookId
    ? await content.getWebhook(connector.webhookId).catch(() => null)
    : null;
  return {
    connectorId: connector.id,
    baseUrl: baseUrl.replace(/\/+$/, ""),
    token,
    signingSecret: webhook?.secret ?? null,
    channelStoreId: cfg.tonbab?.channel_store_id ?? null,
  };
}

export function idempotencyKey(
  connectorId: string,
  orderId: string,
  code: string,
): string {
  return `khaopad:${connectorId}:${orderId}:${code}`;
}

type Fetch = typeof fetch;

async function post(
  cfg: CentralConfig,
  path: string,
  body: Record<string, unknown>,
  idem: string,
  timeoutMs: number,
  fetchImpl: Fetch,
): Promise<
  | { status: number; json: Record<string, unknown> | null }
  | { status: 0; error: string }
> {
  const raw = JSON.stringify(body);
  const headers: Record<string, string> = {
    "content-type": "application/json",
    authorization: `Bearer ${cfg.token}`,
    "idempotency-key": idem,
    "user-agent": "Khaopad-Promotions/1",
  };
  if (cfg.signingSecret)
    headers["khaopad-signature"] = await signatureHeaderV2(
      cfg.signingSecret,
      raw,
    );
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(`${cfg.baseUrl}${path}`, {
      method: "POST",
      headers,
      body: raw,
      signal: ctrl.signal,
      redirect: "error",
    });
    const text = await res.text().catch(() => "");
    let json: Record<string, unknown> | null = null;
    try {
      json = text ? (JSON.parse(text) as Record<string, unknown>) : null;
    } catch {
      json = null;
    }
    return { status: res.status, json };
  } catch (err) {
    return {
      status: 0,
      error: ctrl.signal.aborted
        ? `timeout after ${timeoutMs} ms`
        : err instanceof Error
          ? err.message
          : String(err),
    };
  } finally {
    clearTimeout(timer);
  }
}

const errorCode = (json: Record<string, unknown> | null) =>
  String((json?.error as { code?: string } | undefined)?.code ?? "");

export type ReserveOutcome =
  | { ok: true; reservationId: string; expiresAt: string | null }
  /** The code is used up (or unknown) at Tonbab: refuse it. */
  | { ok: false; reason: "code_used" | "rejected"; detail: string }
  /** Timeout, network, 5xx, 429: refuse (fail closed) and say so. */
  | { ok: false; reason: "unreachable"; detail: string };

export async function reserveCentral(
  cfg: CentralConfig,
  input: {
    orderId: string;
    code: string;
    customer: { email: string | null; phone: string | null };
    amountSatang: number;
    ttlSeconds: number;
  },
  fetchImpl: Fetch = fetch,
): Promise<ReserveOutcome> {
  const r = await post(
    cfg,
    "/api/v1/promotions/codes/reserve",
    {
      code: input.code,
      channel_store_id: cfg.channelStoreId,
      order_ref: input.orderId,
      customer: input.customer,
      amount_satang: input.amountSatang,
      ttl_seconds: input.ttlSeconds,
    },
    idempotencyKey(cfg.connectorId, input.orderId, input.code),
    RESERVE_TIMEOUT_MS,
    fetchImpl,
  );
  if ("error" in r)
    return { ok: false, reason: "unreachable", detail: r.error };
  if (r.status >= 200 && r.status < 300) {
    const id = r.json?.reservation_id;
    if (typeof id !== "string" || !id)
      return {
        ok: false,
        reason: "unreachable",
        detail: "no reservation_id in the answer",
      };
    return {
      ok: true,
      reservationId: id,
      expiresAt:
        typeof r.json?.expires_at === "string" ? r.json.expires_at : null,
    };
  }
  if (r.status === 429 || r.status >= 500)
    return { ok: false, reason: "unreachable", detail: `HTTP ${r.status}` };
  const code = errorCode(r.json);
  if (r.status === 409 && (code === "code_used" || code === "code_reserved"))
    return { ok: false, reason: "code_used", detail: code };
  return {
    ok: false,
    reason: "rejected",
    detail: `HTTP ${r.status} ${code}`.trim(),
  };
}

export type FollowUpOutcome =
  | { done: true; detail: string }
  | { done: false; retryable: boolean; detail: string };

/** Commit or release. 2xx, and "already in that state", are done. */
async function followUp(
  cfg: CentralConfig,
  action: "commit" | "release",
  input: {
    reservationId: string;
    orderId: string;
    code: string;
    body: Record<string, unknown>;
  },
  fetchImpl: Fetch,
): Promise<FollowUpOutcome> {
  const r = await post(
    cfg,
    `/api/v1/promotions/reservations/${encodeURIComponent(input.reservationId)}/${action}`,
    { order_ref: input.orderId, ...input.body },
    `${idempotencyKey(cfg.connectorId, input.orderId, input.code)}:${action}`,
    FOLLOW_UP_TIMEOUT_MS,
    fetchImpl,
  );
  if ("error" in r) return { done: false, retryable: true, detail: r.error };
  if (r.status >= 200 && r.status < 300)
    return { done: true, detail: `HTTP ${r.status}` };
  const code = errorCode(r.json);
  // Already committed / released / lapsed at Tonbab: nothing left to do.
  if (
    r.status === 409 &&
    ["already_committed", "already_released", "reservation_expired"].includes(
      code,
    )
  )
    return { done: true, detail: code };
  if (r.status === 404 && action === "release")
    return { done: true, detail: "not_found" };
  if (r.status === 429 || r.status >= 500)
    return { done: false, retryable: true, detail: `HTTP ${r.status}` };
  return {
    done: false,
    retryable: false,
    detail: `HTTP ${r.status} ${code}`.trim(),
  };
}

export function commitCentral(
  cfg: CentralConfig,
  input: {
    reservationId: string;
    orderId: string;
    code: string;
    amountSatang: number;
  },
  fetchImpl: Fetch = fetch,
) {
  return followUp(
    cfg,
    "commit",
    { ...input, body: { amount_satang: input.amountSatang } },
    fetchImpl,
  );
}

export function releaseCentral(
  cfg: CentralConfig,
  input: {
    reservationId: string;
    orderId: string;
    code: string;
    reason: string;
  },
  fetchImpl: Fetch = fetch,
) {
  return followUp(
    cfg,
    "release",
    { ...input, body: { reason: input.reason } },
    fetchImpl,
  );
}
