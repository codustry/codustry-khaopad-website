/**
 * The thin, versioned webhook body of the connector contract
 * (`format: "event_v1"`):
 *
 * ```json
 * { "id": "evt_…", "type": "order.paid", "created_at": "…",
 *   "api_version": "2026-12-25", "data": { … } }
 * ```
 *
 * `data` carries ids and states only. Receivers fetch the full record
 * from the Admin API (`GET /api/v1/admin/orders/{id}`); the webhook is a
 * trigger, never the source of truth. Every event carries
 * `origin_connector` (null unless a connector caused it), and order
 * events carry `channel`, so a connector can ignore its own changes.
 */
import { API_VERSION } from "$lib/server/admin-api/core";

type Payload = Record<string, unknown>;

const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" ? v : null);

/** `origin_connector` from a payload, in either key style. */
export function originConnectorOf(p: Payload): string | null {
  const direct = str(p.origin_connector) ?? str(p.originConnector);
  if (direct) return direct;
  const origin = p.origin as { connector_id?: unknown } | undefined;
  return str(origin?.connector_id);
}

export function eventV1Data(
  event: string,
  p: Payload,
  createdAt: string,
): Payload {
  const origin_connector = originConnectorOf(p);
  const updated_at = str(p.updatedAt) ?? str(p.updated_at) ?? createdAt;
  if (event.startsWith("order.")) {
    return {
      order_id: str(p.orderId) ?? str(p.order_id) ?? str(p.id),
      order_number: str(p.orderNumber) ?? str(p.order_number),
      financial_status: str(p.financialStatus) ?? str(p.financial_status),
      previous_financial_status:
        str(p.previousFinancialStatus) ?? str(p.previous_financial_status),
      fulfillment_status: str(p.fulfillmentStatus) ?? str(p.fulfillment_status),
      channel: str(p.channel),
      origin_connector,
      updated_at,
    };
  }
  if (event.startsWith("inventory.")) {
    return {
      sku: str(p.sku),
      variant_id: str(p.variant_id) ?? str(p.variantId),
      on_hand: num(p.on_hand) ?? num(p.onHand),
      reserved: num(p.reserved),
      available: num(p.available),
      origin_connector,
      updated_at,
    };
  }
  if (event.startsWith("product.")) {
    return {
      product_id: str(p.product_id) ?? str(p.productId) ?? str(p.id),
      origin_connector,
      updated_at,
    };
  }
  if (event.startsWith("discount.")) {
    // Promotions v2 (contracts/connectors/promotions.md §4): the payload
    // is already in wire shape. Facts about Khao Pad orders, so no
    // origin_connector (the no-echo rule does not apply).
    const allowed =
      event === "discount.updated"
        ? ["discount_id", "external_id", "status", "paused_locally"]
        : [
            "discount_id",
            "external_id",
            "code",
            "code_external_ref",
            "order_id",
            "order_number",
            "channel",
            "central_status",
            ...(event === "discount.redeemed" ? ["amount_satang"] : []),
            ...(event === "discount.released" ? ["reason"] : []),
          ];
    const data: Payload = {};
    for (const k of allowed) data[k] = p[k] ?? null;
    data.updated_at = updated_at;
    return data;
  }
  if (event === "ping") {
    return { connector_id: str(p.connector_id), origin_connector: null };
  }
  return { ...p, origin_connector };
}

export function eventV1Body(
  event: string,
  id: string,
  createdAt: string,
  p: Payload,
) {
  return {
    id,
    type: event,
    created_at: createdAt,
    api_version: API_VERSION,
    data: eventV1Data(event, p, createdAt),
  };
}
