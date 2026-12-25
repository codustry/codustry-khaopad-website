/**
 * Stock writes from the Admin API, with their side effects: audit log,
 * the `inventory.adjusted` webhook (tagged with the calling key so a
 * connector can ignore its own echo) and back-in-stock email when
 * stock goes up.
 */
import { logAudit } from "$lib/server/audit";
import { background, type BackgroundPlatform } from "$lib/server/background";
import type { ContentProvider } from "$lib/server/content/types";
import { dispatchEvent } from "$lib/server/webhooks";
import { notifyBackInStock } from "$plugins/shop/back-in-stock";
import { AdminApiError } from "./errors";
import { parseSetOnHandBody, setOnHand, type SetOnHandResult } from "./catalog";
import { getConnectorByApiKey } from "$lib/server/connectors/service";
import { stockOwner } from "$lib/server/connectors/tonbab";

export const MAX_BULK_ITEMS = 100;

type Deps = {
  env: App.Platform["env"];
  content: ContentProvider;
  platform: BackgroundPlatform;
  apiKey: { id: string };
};

export async function applyStock(
  deps: Deps,
  sku: string,
  body: unknown,
): Promise<SetOnHandResult> {
  const input = parseSetOnHandBody(sku, body);
  const sourceRef =
    body && typeof (body as { source_ref?: unknown }).source_ref === "string"
      ? String((body as { source_ref: string }).source_ref).slice(0, 255)
      : null;
  // Single stock master: while a connector owns stock, only its own key
  // may set counts.
  const owner = await stockOwner(deps.env.DB);
  if (owner && owner.apiKeyId !== deps.apiKey.id) {
    throw new AdminApiError(
      409,
      "conflict",
      `Stock is managed in ${owner.name} while it is connected. Change it there.`,
      { stock_owner: owner.name.toLowerCase(), sku: input.sku },
    );
  }
  const result = await setOnHand(deps.env.DB, input);
  const originConnector = result.applied
    ? ((await getConnectorByApiKey(deps.env.DB, deps.apiKey.id))?.id ?? null)
    : null;
  if (result.applied && result.on_hand !== result.previous_on_hand) {
    await logAudit(deps.env.DB, null, "inventory.adjusted", result.variant_id, {
      via: "admin_api",
      apiKeyId: deps.apiKey.id,
      sku: result.sku,
      previousOnHand: result.previous_on_hand,
      newOnHand: result.on_hand,
      observedAt: input.observedAt,
      sourceRef,
      originConnector,
    });
    background(
      deps.platform,
      dispatchEvent(deps.content, {
        event: "inventory.adjusted",
        payload: {
          sku: result.sku,
          variant_id: result.variant_id,
          on_hand: result.on_hand,
          reserved: result.reserved,
          available: result.available,
          previous_on_hand: result.previous_on_hand,
          origin: { api_key_id: deps.apiKey.id },
          origin_connector: originConnector,
          updated_at: result.updated_at,
        },
      }),
    );
    if (result.on_hand > result.previous_on_hand) {
      background(
        deps.platform,
        notifyBackInStock(deps.env, deps.env.DB, result.variant_id),
      );
    }
  }
  return result;
}

export type BulkItemResult = {
  sku: string;
  applied: boolean;
  reason?: string;
  error?: { code: string; message: string };
};

export async function applyStockBulk(
  deps: Deps,
  body: unknown,
): Promise<BulkItemResult[]> {
  const items = (body as { items?: unknown } | null)?.items;
  if (!Array.isArray(items)) {
    throw new AdminApiError(
      400,
      "invalid_request",
      "Body must be { items: [...] }.",
      { field: "items" },
    );
  }
  if (items.length > MAX_BULK_ITEMS) {
    throw new AdminApiError(
      413,
      "too_large",
      `At most ${MAX_BULK_ITEMS} items per request.`,
      {
        max: MAX_BULK_ITEMS,
      },
    );
  }
  const results: BulkItemResult[] = [];
  // Sequential on purpose: each item is a few D1 round-trips, and one
  // bad item must never fail the rest.
  for (const raw of items) {
    const sku =
      raw && typeof (raw as { sku?: unknown }).sku === "string"
        ? (raw as { sku: string }).sku
        : "";
    try {
      const r = await applyStock(deps, sku, raw);
      results.push({
        sku: r.sku,
        applied: r.applied,
        ...(r.reason ? { reason: r.reason } : {}),
      });
    } catch (err) {
      if (err instanceof AdminApiError) {
        results.push({
          sku,
          applied: false,
          error: { code: err.code, message: err.message },
        });
      } else {
        console.error(`[admin-api] bulk stock item ${sku} failed`, err);
        results.push({
          sku,
          applied: false,
          error: {
            code: "internal_error",
            message: "Unexpected error for this item; retry it.",
          },
        });
      }
    }
  }
  return results;
}
