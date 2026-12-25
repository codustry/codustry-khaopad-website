/**
 * Tonbab connector, Khao Pad side (connector contract §1, §6, §8).
 *
 * Pairing: a super admin clicks Connect; Khao Pad creates a pending
 * connector, a scoped API key that expires in 30 minutes unless
 * activated, a disabled `event_v1` webhook subscription carrying the
 * outbound signing secret, and the inbound secret Tonbab signs POS
 * pushes with. All of it goes into ONE pairing code shown once:
 * `KPPAIR1.<base64url(JSON)>`. Regenerating revokes the previous set.
 *
 * Handshake: Tonbab calls `POST /api/v1/admin/connectors/{id}/activate`
 * with the key and its webhook URL. Khao Pad validates the URL, clears
 * the key's expiry, enables the subscription, marks the connector active
 * and sends a signed `ping`.
 *
 * Stock owner: while Tonbab is paired with `inventory.sync` on, it owns
 * stock counts for every variant with a SKU. Admin stock edits and other
 * keys' stock writes for those SKUs are refused (see `stockOwner`).
 *
 * No echo: events Tonbab caused carry `origin_connector` and are never
 * delivered to its subscription (webhooks dispatcher).
 */
import { drizzle } from "drizzle-orm/d1";
import { and, desc, eq } from "drizzle-orm";
import { logAudit } from "$lib/server/audit";
import { apiKeys, webhookDeliveries } from "$lib/server/content/schema";
import type { ApiKeyScope } from "$lib/api-scopes";
import type { ContentProvider, WebhookEvent } from "$lib/server/content/types";
import { deleteSecret, setSecret } from "$lib/server/secrets/service";
import { deliverToWebhook } from "$lib/server/webhooks";
import { validateWebhookUrl } from "$lib/server/webhooks/url";
import { AdminApiError } from "$lib/server/admin-api/errors";
import {
  ConnectorError,
  connectorHealth,
  createConnector,
  getActiveConnectorByKind,
  getConnector,
  patchConnector,
} from "./service";
import type { ConnectorRecord } from "./types";
import { PROMOTIONS_TOKEN_SECRET } from "./tonbab-promotions";
import {
  loadProductSyncSettings,
  productSyncEnabled,
} from "./product-sync/engine";

export const TONBAB_KIND = "tonbab";
export const API_VERSION = "2026-12-25";
export const PAIRING_TTL_MS = 30 * 60_000;
export const PAIRING_PREFIX = "KPPAIR1.";

/**
 * Promotions v2: Tonbab is the promotion master and pushes promotions
 * and personal codes to every channel it sells on, so a pairing asks for
 * both discount scopes. A pairing made before they existed gets them
 * from "Grant discount access" (grantTonbabDiscountAccess).
 */
export const TONBAB_DISCOUNT_SCOPES: ApiKeyScope[] = [
  "discounts:read",
  "discounts:write",
];

export const TONBAB_SCOPES: ApiKeyScope[] = [
  "orders:read",
  "products:read",
  "inventory:read",
  "inventory:write",
  "customers:read",
  "fulfillments:write",
  ...TONBAB_DISCOUNT_SCOPES,
];

/** Uses of Tonbab-managed codes on this site (promotions.md §4). */
export const TONBAB_DISCOUNT_EVENTS: WebhookEvent[] = [
  "discount.reserved",
  "discount.redeemed",
  "discount.released",
  "discount.updated",
] as WebhookEvent[];

export const TONBAB_EVENTS: WebhookEvent[] = [
  "ping",
  "order.created",
  "order.paid",
  "order.cancelled",
  "order.refunded",
  "order.fulfilled",
  "order.delivered",
  "order.tax_invoice_requested",
  "inventory.adjusted",
  "product.created",
  "product.updated",
  "product.deleted",
  ...TONBAB_DISCOUNT_EVENTS,
] as WebhookEvent[];

/** Placeholder until Tonbab registers its URL; the subscription is disabled. */
const PENDING_WEBHOOK_URL = "https://pending.invalid/khaopad-pairing";

type Deps = { env: App.Platform["env"]; content: ContentProvider };

function randomToken(prefix: string): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return (
    prefix +
    btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
  );
}

export function encodePairingCode(payload: Record<string, unknown>): string {
  const json = new TextEncoder().encode(JSON.stringify(payload));
  let bin = "";
  for (const b of json) bin += String.fromCharCode(b);
  return (
    PAIRING_PREFIX +
    btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
  );
}

export function decodePairingCode(
  code: string,
): Record<string, unknown> | null {
  if (!code.startsWith(PAIRING_PREFIX)) return null;
  const b64 = code
    .slice(PAIRING_PREFIX.length)
    .replace(/-/g, "+")
    .replace(/_/g, "/");
  try {
    const bin = atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4));
    return JSON.parse(
      new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0))),
    );
  } catch {
    return null;
  }
}

/** Revoke the key, drop the subscription, wipe the inbound secret. */
async function releaseCredentials(
  deps: Deps,
  connector: ConnectorRecord,
  actorId: string | null,
): Promise<void> {
  if (connector.apiKeyId) await deps.content.revokeApiKey(connector.apiKeyId);
  if (connector.webhookId)
    await deps.content.deleteWebhook(connector.webhookId);
  for (const ref of connector.secretRefs) {
    await deleteSecret(deps.env, ref).catch(() => {});
  }
  await patchConnector(deps.env.DB, connector.id, {
    secretRefs: [],
    webhookId: null,
  });
  await logAudit(
    deps.env.DB,
    actorId,
    "connector.secret_change",
    connector.id,
    {
      kind: connector.kind,
      change: "revoked",
    },
  );
}

export type PairingResult = {
  code: string;
  connectorId: string;
  expiresAt: string;
};

/**
 * Create (or regenerate) a pairing code. Refused while an active or
 * paused Tonbab connection exists: disconnect it first.
 */
export async function createTonbabPairing(
  deps: Deps,
  input: { siteUrl: string; siteName: string; actorId: string },
  now: Date = new Date(),
): Promise<PairingResult> {
  const d1 = deps.env.DB;
  const existing = await getActiveConnectorByKind(d1, TONBAB_KIND);
  if (existing && existing.status !== "pending") {
    throw new ConnectorError(
      "Tonbab is already connected. Disconnect it before pairing again.",
      "already_installed",
    );
  }
  if (existing) {
    // Regenerating: the old code must stop working at once.
    await releaseCredentials(deps, existing, input.actorId);
    await patchConnector(d1, existing.id, { status: "disconnected" });
    await logAudit(d1, input.actorId, "connector.disconnect", existing.id, {
      kind: TONBAB_KIND,
      reason: "pairing_regenerated",
    });
  }

  const connector = await createConnector(
    d1,
    {
      kind: TONBAB_KIND,
      actorId: input.actorId,
      status: "pending",
      // Product sync starts off: an admin reviews the price-owner and
      // title settings, then turns it on (it can relink existing SKUs).
      capabilities: [
        "orders.export",
        "orders.import",
        "inventory.sync",
        "accounting.post",
      ],
    },
    now,
  );
  const createdAt = now.toISOString();
  const expiresAt = new Date(now.getTime() + PAIRING_TTL_MS).toISOString();
  const { rawKey, record } = await deps.content.createApiKey({
    label: "Tonbab connector",
    scopes: TONBAB_SCOPES,
    expiresAt,
    createdBy: input.actorId,
  });
  const webhookSecret = randomToken("whsec_");
  const inboundSecret = randomToken("insec_");
  const webhook = await deps.content.createWebhook({
    label: "Tonbab connector",
    url: PENDING_WEBHOOK_URL,
    events: TONBAB_EVENTS,
    enabled: false,
    secret: webhookSecret,
    format: "event_v1",
    connectorId: connector.id,
    createdBy: input.actorId,
  });
  await setSecret(
    deps.env,
    "TONBAB_INBOUND_SECRET",
    inboundSecret,
    input.actorId,
  );
  await patchConnector(d1, connector.id, {
    apiKeyId: record.id,
    webhookId: webhook.id,
    secretRefs: ["TONBAB_INBOUND_SECRET"],
    config: { site_url: input.siteUrl },
  });
  await logAudit(d1, input.actorId, "connector.secret_change", connector.id, {
    kind: TONBAB_KIND,
    change: "pairing_code_created",
    apiKeyPrefix: record.prefix,
    expiresAt,
  });

  const code = encodePairingCode({
    v: 1,
    kind: "khaopad.pairing",
    site_url: input.siteUrl,
    site_name: input.siteName,
    connector_id: connector.id,
    api_key: rawKey,
    scopes: TONBAB_SCOPES,
    webhook_secret: webhookSecret,
    inbound_secret: inboundSecret,
    created_at: createdAt,
    expires_at: expiresAt,
  });
  return { code, connectorId: connector.id, expiresAt };
}

/** The connector a self-scoped key acts on; 404 unless the key owns it. */
async function ownConnector(
  d1: D1Database,
  connectorId: string,
  keyId: string,
) {
  const connector = await getConnector(d1, connectorId);
  if (!connector || connector.apiKeyId !== keyId) {
    throw new AdminApiError(
      404,
      "not_found",
      "Connector not found for this key.",
    );
  }
  if (connector.status === "disconnected") {
    throw new AdminApiError(
      409,
      "conflict",
      "This connector was disconnected. Pair again.",
    );
  }
  return connector;
}

/** Paused by an admin in Khao Pad (not by the remote side). */
export function isAdminPaused(c: {
  status: string;
  config: Record<string, unknown>;
}): boolean {
  return c.status === "paused" && c.config.paused_by === "admin";
}

function safeOrigin(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

function productUrlTemplate(v: unknown): string | null {
  const raw = cleanString(v, 500);
  if (!raw || !raw.includes("{id}")) return null;
  try {
    return new URL(raw.replace("{id}", "x")).protocol === "https:" ? raw : null;
  } catch {
    return null;
  }
}

function cleanString(v: unknown, max: number): string | null {
  return typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null;
}

export async function activateConnector(
  deps: Deps & { platform?: App.Platform },
  connectorId: string,
  key: { id: string },
  body: unknown,
  opts: {
    allowHttp?: boolean;
    background?: (p: Promise<unknown>) => void;
  } = {},
) {
  const d1 = deps.env.DB;
  const connector = await ownConnector(d1, connectorId, key.id);
  if (isAdminPaused(connector)) {
    throw new AdminApiError(
      409,
      "conflict",
      "An admin paused this connection in Khao Pad. It can only be resumed there.",
    );
  }
  const b = (body && typeof body === "object" ? body : {}) as Record<
    string,
    unknown
  >;
  const rawUrl = typeof b.webhook_url === "string" ? b.webhook_url : "";
  if (rawUrl.length > 2048) {
    throw new AdminApiError(
      400,
      "invalid_request",
      "webhook_url is too long.",
      { field: "webhook_url" },
    );
  }
  const check = validateWebhookUrl(rawUrl, { allowHttp: opts.allowHttp });
  if (!check.ok) {
    throw new AdminApiError(
      400,
      "invalid_request",
      `webhook_url: ${check.error}`,
      { field: "webhook_url" },
    );
  }
  const t = (
    b.tonbab && typeof b.tonbab === "object" ? b.tonbab : {}
  ) as Record<string, unknown>;
  const tonbab = {
    tenant_id: cleanString(t.tenant_id, 200),
    company_name: cleanString(t.company_name, 200),
    channel_store_id: cleanString(t.channel_store_id, 200),
    // Product sync: where "Edit in Tonbab" links go, e.g.
    // https://app.tonbab.com/products/{id}/edit. https only.
    product_url_template: productUrlTemplate(t.product_url_template),
  };

  // Promotions §7: Tonbab's promotions API for cross-channel codes. The
  // token is stored sealed and never echoed; re-activation rotates it.
  let promotionsApi = (
    connector.config as { promotions_api?: { base_url: string } }
  ).promotions_api;
  if (t.promotions_api !== undefined && t.promotions_api !== null) {
    const pa = (
      typeof t.promotions_api === "object" ? t.promotions_api : {}
    ) as Record<string, unknown>;
    const baseUrl = typeof pa.base_url === "string" ? pa.base_url.trim() : "";
    const token = typeof pa.token === "string" ? pa.token.trim() : "";
    const urlCheck = validateWebhookUrl(baseUrl, {
      allowHttp: opts.allowHttp,
    });
    if (!urlCheck.ok || baseUrl.length > 2048) {
      throw new AdminApiError(
        400,
        "invalid_request",
        `tonbab.promotions_api.base_url: ${urlCheck.ok ? "too long" : urlCheck.error}`,
        { field: "tonbab.promotions_api.base_url" },
      );
    }
    if (token.length < 16 || token.length > 1024 || /\s/.test(token)) {
      throw new AdminApiError(
        400,
        "invalid_request",
        "tonbab.promotions_api.token must be 16-1024 characters without spaces.",
        { field: "tonbab.promotions_api.token" },
      );
    }
    await setSecret(
      deps.env,
      PROMOTIONS_TOKEN_SECRET,
      token,
      `connector:${connector.id}`,
    );
    promotionsApi = { base_url: baseUrl.replace(/\/+$/, "") };
  }

  await drizzle(d1)
    .update(apiKeys)
    .set({ expiresAt: null })
    .where(eq(apiKeys.id, key.id))
    .run();
  if (connector.webhookId) {
    await deps.content.updateWebhook(connector.webhookId, {
      url: rawUrl.trim(),
      enabled: true,
    });
  }
  const { paused_by: _pausedBy, ...prevConfig } = connector.config;
  void _pausedBy;
  await patchConnector(d1, connector.id, {
    status: "active",
    config: {
      ...prevConfig,
      webhook_url: rawUrl.trim(),
      tonbab,
      ...(promotionsApi ? { promotions_api: promotionsApi } : {}),
    },
    ...(promotionsApi && !connector.secretRefs.includes(PROMOTIONS_TOKEN_SECRET)
      ? { secretRefs: [...connector.secretRefs, PROMOTIONS_TOKEN_SECRET] }
      : {}),
    lastError: null,
  });
  const prevUrl =
    typeof connector.config.webhook_url === "string"
      ? connector.config.webhook_url
      : null;
  if (prevUrl && prevUrl !== rawUrl.trim()) {
    // Where order and customer events go is security-relevant: record
    // every move as its own entry (origins only; paths may hold tokens).
    await logAudit(d1, null, "connector.update", connector.id, {
      kind: connector.kind,
      via: "remote",
      change: "webhook_url",
      from: safeOrigin(prevUrl),
      to: safeOrigin(rawUrl.trim()),
    });
  }
  await logAudit(d1, null, "connector.activate", connector.id, {
    kind: connector.kind,
    via: "remote",
    company: tonbab.company_name,
  });

  if (connector.webhookId) {
    const webhook = await deps.content.getWebhook(connector.webhookId);
    if (webhook) {
      const ping = deliverToWebhook(
        deps.content,
        webhook,
        "ping" as WebhookEvent,
        {
          connector_id: connector.id,
        },
      );
      if (opts.background) opts.background(ping);
      else await ping.catch(() => {});
    }
  }

  return {
    connector_id: connector.id,
    status: "active",
    api_version: API_VERSION,
    scopes: TONBAB_SCOPES,
    events: TONBAB_EVENTS,
  };
}

/** Tonbab turned the connection off on its side: show it as paused. */
export async function deactivateConnector(
  d1: D1Database,
  connectorId: string,
  key: { id: string },
) {
  const connector = await ownConnector(d1, connectorId, key.id);
  if (connector.status !== "paused") {
    await patchConnector(d1, connector.id, {
      status: "paused",
      config: { ...connector.config, paused_by: "remote" },
    });
    await logAudit(d1, null, "connector.pause", connector.id, {
      kind: connector.kind,
      via: "remote",
    });
  }
  return { connector_id: connector.id, status: "paused" };
}

export async function connectorHealthReport(
  d1: D1Database,
  connectorId: string,
  key: { id: string },
) {
  const connector = await ownConnector(d1, connectorId, key.id);
  const health = await connectorHealth(d1, connector);
  const lastOut = connector.webhookId
    ? await drizzle(d1)
        .select({ at: webhookDeliveries.updatedAt })
        .from(webhookDeliveries)
        .where(
          and(
            eq(webhookDeliveries.webhookId, connector.webhookId),
            eq(webhookDeliveries.status, "succeeded"),
          ),
        )
        .orderBy(desc(webhookDeliveries.updatedAt))
        .limit(1)
        .get()
    : null;
  const keyScopes = await apiKeyScopes(d1, key.id);
  return {
    status: connector.status,
    // Promotions v2 (promotions.md §1): what this site can run for the
    // connector. `discounts.v2` needs the discount scopes on this key.
    capabilities: discountCapabilities(connector, keyScopes),
    last_inbound_at: connector.lastInboundAt,
    last_outbound_at: lastOut?.at ?? connector.lastOutboundAt,
    errors_24h: health.errors24h,
    api_version: API_VERSION,
    // Product sync (contracts/connectors/product-sync.md §2): whether
    // pushes are accepted and who owns which field.
    product_sync: {
      enabled: productSyncEnabled(connector),
      push_path: "/api/connectors/tonbab/products",
      ...(await loadProductSyncSettings(d1)),
    },
  };
}

async function apiKeyScopes(d1: D1Database, keyId: string): Promise<string[]> {
  const row = await drizzle(d1)
    .select({ scopes: apiKeys.scopes })
    .from(apiKeys)
    .where(eq(apiKeys.id, keyId))
    .get();
  try {
    const parsed = JSON.parse(row?.scopes ?? "[]");
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

/** Promotions v2 capability strings for `health`. */
export function discountCapabilities(
  connector: ConnectorRecord,
  keyScopes: readonly string[],
): string[] {
  const caps: string[] = [];
  if (TONBAB_DISCOUNT_SCOPES.every((s) => keyScopes.includes(s))) {
    caps.push("discounts.v2");
    // §7: Khao Pad calls Tonbab's reserve/commit/release for
    // redemption_scope "global" codes.
    const api = (connector.config as { promotions_api?: { base_url?: string } })
      .promotions_api;
    if (api?.base_url && connector.secretRefs.includes(PROMOTIONS_TOKEN_SECRET))
      caps.push("discounts.central_reserve");
  }
  return caps;
}

/**
 * "Grant discount access" for a pairing made before the discount scopes
 * existed: adds discounts:read / discounts:write to the connector's key
 * and the discount.* events to its subscription, audits it, and tells
 * Tonbab with `connector.scopes_changed` so it re-reads `health`.
 * Idempotent.
 */
export async function grantTonbabDiscountAccess(
  deps: Deps,
  connectorId: string,
  actorId: string,
): Promise<{ scopes: string[]; changed: boolean }> {
  const d1 = deps.env.DB;
  const connector = await getConnector(d1, connectorId);
  if (
    !connector ||
    connector.kind !== TONBAB_KIND ||
    connector.status === "disconnected" ||
    !connector.apiKeyId
  ) {
    throw new ConnectorError("Tonbab is not connected.", "not_found");
  }
  const current = await apiKeyScopes(d1, connector.apiKeyId);
  const next = [...new Set([...current, ...TONBAB_DISCOUNT_SCOPES])];
  const changed = next.length !== current.length;
  if (changed) {
    await drizzle(d1)
      .update(apiKeys)
      .set({ scopes: JSON.stringify(next) })
      .where(eq(apiKeys.id, connector.apiKeyId))
      .run();
  }
  let webhook = connector.webhookId
    ? await deps.content.getWebhook(connector.webhookId)
    : null;
  if (webhook) {
    const events = [
      ...new Set([...webhook.events, ...TONBAB_DISCOUNT_EVENTS]),
    ] as WebhookEvent[];
    if (events.length !== webhook.events.length) {
      webhook =
        (await deps.content.updateWebhook(webhook.id, { events })) ?? webhook;
    }
  }
  if (changed) {
    await logAudit(d1, actorId, "connector.scopes_change", connector.id, {
      kind: connector.kind,
      added: TONBAB_DISCOUNT_SCOPES.filter((s) => !current.includes(s)),
    });
    if (webhook?.enabled) {
      await deliverToWebhook(
        deps.content,
        webhook,
        "connector.scopes_changed" as WebhookEvent,
        { connector_id: connector.id, scopes: next },
      ).catch(() => {});
    }
  }
  return { scopes: next, changed };
}

/** Disconnect hook: everything the pairing created is revoked. */
export async function tonbabOnDisconnect(
  deps: Deps,
  connector: ConnectorRecord,
) {
  await releaseCredentials(deps, connector, null);
}

/**
 * Who owns stock counts. When Tonbab is paired (active or paused) with
 * `inventory.sync` on, it owns every variant that has a SKU, and
 * Khao Pad-side edits are refused; only the connector's own key may set
 * them. Returns null when Khao Pad owns stock.
 */
export async function stockOwner(d1: D1Database): Promise<{
  connectorId: string;
  apiKeyId: string | null;
  name: string;
} | null> {
  const c = await getActiveConnectorByKind(d1, TONBAB_KIND).catch(() => null);
  if (!c || (c.status !== "active" && c.status !== "paused")) return null;
  if (!c.capabilities.includes("inventory.sync")) return null;
  return { connectorId: c.id, apiKeyId: c.apiKeyId, name: "Tonbab" };
}
