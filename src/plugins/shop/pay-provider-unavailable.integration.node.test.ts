/**
 * v5.1 SF-01: a shop without gateway credentials.
 *
 *  - checkout offers only the methods that can take a payment
 *    (availableGatewayMethods), so PromptPay QR is not the default;
 *  - /checkout/pay, which answers shoppers, never names secret keys or
 *    the admin path when a provider is not configured. The detail stays
 *    in the server log.
 */
import type Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { d1Shim, migratedDatabase } from "$lib/server/testing/sqlite-d1";
import { POST as payPOST } from "../../routes/api/shop/checkout/pay/+server";
import { availableGatewayMethods } from "./beam-config.server";

let sqlite: Database.Database;
let d1: D1Database;
const NOW = "2026-12-26T10:00:00.000Z";

const contentStub = {
  getSettings: async () => ({ enabledPlugins: ["shop"] }),
} as unknown as import("$lib/server/content/types").ContentProvider;

beforeEach(() => {
  sqlite = migratedDatabase();
  d1 = d1Shim(sqlite);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      throw new Error("unexpected network call");
    }),
  );
  vi.spyOn(console, "error").mockImplementation(() => {});
  sqlite
    .prepare(
      `INSERT INTO shop_orders
         (id, order_number, email, status, financial_status, provider_name,
          subtotal_satang, total_satang, created_at, updated_at)
       VALUES ('o1', 'KP-2026-0001', 'buyer@example.com', 'pending', 'pending',
               'beam', 25000, 25000, ?, ?)`,
    )
    .run(NOW, NOW);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function pay(method: string) {
  const url = new URL("http://localhost/api/shop/checkout/pay");
  return payPOST({
    request: new Request(url, {
      method: "POST",
      body: JSON.stringify({ orderId: "o1", method }),
      headers: {
        "content-type": "application/json",
        origin: "http://localhost",
      },
    }),
    url,
    cookies: { get: () => undefined },
    platform: { env: { DB: d1 } },
    locals: { content: contentStub, user: null },
  } as unknown as Parameters<typeof payPOST>[0]);
}

describe("no gateway configured", () => {
  it("offers neither PromptPay QR nor card", async () => {
    expect(await availableGatewayMethods({ DB: d1 })).toEqual({
      promptpay: false,
      card: false,
    });
  });

  it("offers both once Beam is set up", async () => {
    expect(
      await availableGatewayMethods({
        DB: d1,
        BEAM_MERCHANT_ID: "m",
        BEAM_API_KEY: "k",
        BEAM_WEBHOOK_SECRET: "w",
      }),
    ).toEqual({ promptpay: true, card: true });
  });

  it("pay answers with a code and a neutral message, no secret names", async () => {
    const res = await pay("promptpay");
    expect(res.status).toBe(503);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.code).toBe("PAYMENT_PROVIDER_NOT_CONFIGURED");
    const text = JSON.stringify(body);
    expect(text).not.toMatch(/BEAM_|STRIPE_|\/admin|secrets/);
    expect(body).not.toHaveProperty("missing");
    // The operator still gets the detail in the log.
    expect(String(vi.mocked(console.error).mock.calls[0]?.[0])).toContain(
      "BEAM_",
    );
  });
});
