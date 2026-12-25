/**
 * Admin API: mark an order fulfilled (`POST /orders/{id}/fulfillments`).
 *
 * Goes through the same OrderService path as the admin "Mark fulfilled"
 * button, so the timeline entry, the `order.fulfilled` webhook and the
 * shipped email behave identically. Partial fulfilment does not exist
 * in the shop yet, so `line_ids` must be null (all lines).
 */
import { logAudit } from "$lib/server/audit";
import { background, type BackgroundPlatform } from "$lib/server/background";
import type { ContentProvider } from "$lib/server/content/types";
import { dispatchEvent } from "$lib/server/webhooks";
import { OrderService } from "$plugins/shop/order-service";
import { sendShippedEmail } from "$plugins/shop/email";
import { AdminApiError } from "./errors";
import { getOrderRow, serializeOrders } from "./orders";
import { getConnectorByApiKey } from "$lib/server/connectors/service";

export type FulfilInput = {
  carrier: string | null;
  trackingNumber: string | null;
  notifyCustomer: boolean;
  externalRef: string | null;
};

function optString(
  b: Record<string, unknown>,
  field: string,
  max: number,
): string | null {
  const v = b[field];
  if (v === undefined || v === null) return null;
  if (typeof v !== "string" || v.length > max) {
    throw new AdminApiError(
      400,
      "invalid_request",
      `${field} must be a string of at most ${max} characters.`,
      {
        field,
      },
    );
  }
  return v.trim() || null;
}

export function parseFulfilBody(body: unknown): FulfilInput {
  if (!body || typeof body !== "object") {
    throw new AdminApiError(
      400,
      "invalid_request",
      "Body must be a JSON object.",
    );
  }
  const b = body as Record<string, unknown>;
  if (b.line_ids !== undefined && b.line_ids !== null) {
    throw new AdminApiError(
      400,
      "invalid_request",
      "Partial fulfilment is not supported yet; send line_ids: null to fulfil every line.",
      { field: "line_ids" },
    );
  }
  if (
    b.notify_customer !== undefined &&
    typeof b.notify_customer !== "boolean"
  ) {
    throw new AdminApiError(
      400,
      "invalid_request",
      "notify_customer must be a boolean.",
      {
        field: "notify_customer",
      },
    );
  }
  return {
    carrier: optString(b, "carrier", 64),
    trackingNumber: optString(b, "tracking_number", 128),
    notifyCustomer: b.notify_customer !== false,
    externalRef: optString(b, "external_ref", 255),
  };
}

export async function fulfilOrder(
  deps: {
    env: App.Platform["env"];
    content: ContentProvider;
    platform: BackgroundPlatform;
    apiKey: { id: string; label: string };
  },
  idOrNumber: string,
  input: FulfilInput,
  opts: { includeCustomer: boolean },
): Promise<{ status: 200 | 201; body: unknown }> {
  const { env, content, platform, apiKey } = deps;
  const row = await getOrderRow(env.DB, idOrNumber);
  if (!row)
    throw new AdminApiError(404, "not_found", `Order ${idOrNumber} not found.`);

  const originConnector =
    (await getConnectorByApiKey(env.DB, apiKey.id))?.id ?? null;
  const svc = new OrderService(env.DB, {
    emitEvent: (event, payload) =>
      background(
        platform,
        dispatchEvent(content, {
          event,
          payload: {
            ...payload,
            origin: { api_key_id: apiKey.id },
            origin_connector: originConnector,
          },
        }),
      ),
  });

  let status: 200 | 201 = 200;
  if (row.fulfillmentStatus === "unfulfilled") {
    const fulfillment = await svc.markFulfilled(row.id, {
      carrier: input.carrier,
      trackingNumber: input.trackingNumber,
      actorEmail: `api:${apiKey.label}`,
    });
    if (!fulfillment) {
      throw new AdminApiError(
        409,
        "conflict",
        "Order is not in a fulfillable state (it must be paid).",
        { financial_status: row.financialStatus },
      );
    }
    status = 201;
    await logAudit(env.DB, null, "order.fulfilled", row.id, {
      via: "admin_api",
      apiKeyId: apiKey.id,
      carrier: input.carrier,
      trackingNumber: input.trackingNumber,
      externalRef: input.externalRef,
    });
    if (input.notifyCustomer) {
      const order = await svc.getOrder(row.id);
      if (order) {
        const sent = await sendShippedEmail(env, order, fulfillment).catch(
          () => false,
        );
        if (sent) await svc.markFulfillmentNotified(fulfillment.id);
      }
    }
  }
  // Already fulfilled (or delivered): idempotent, return the order as is.
  const fresh = await getOrderRow(env.DB, row.id);
  const [body] = await serializeOrders(env.DB, fresh ? [fresh] : [row], opts);
  return { status, body };
}
