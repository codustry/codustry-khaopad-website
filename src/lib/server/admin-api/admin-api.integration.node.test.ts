/**
 * Admin API v1 end to end: real migrations (better-sqlite3), real route
 * handlers, real auth/scope/rate-limit/idempotency code. Response shapes
 * are checked key-for-key against the shared connector contract
 * fixtures in contracts/connectors/fixtures/.
 */
import Database from "better-sqlite3";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { d1Shim, migratedDatabase } from "$lib/server/testing/sqlite-d1";
import { RATE_LIMIT_PER_MINUTE } from "./core";
import { GET as listOrdersRoute } from "../../../routes/api/v1/admin/orders/+server";
import { GET as getOrderRoute } from "../../../routes/api/v1/admin/orders/[id]/+server";
import { POST as fulfilRoute } from "../../../routes/api/v1/admin/orders/[id]/fulfillments/+server";
import { GET as listProductsRoute } from "../../../routes/api/v1/admin/products/+server";
import { GET as getProductRoute } from "../../../routes/api/v1/admin/products/[id]/+server";
import {
  GET as listInventoryRoute,
  PUT as bulkInventoryRoute,
} from "../../../routes/api/v1/admin/inventory/+server";
import { PUT as putInventoryRoute } from "../../../routes/api/v1/admin/inventory/[sku]/+server";

const FIXTURES = new URL(
  "../../../../contracts/connectors/fixtures/",
  import.meta.url,
).pathname;
const fixture = (name: string) =>
  JSON.parse(readFileSync(FIXTURES + name, "utf8"));

let sqlite: Database.Database;
let d1: D1Database;
let n = 0;

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

function seedKey(
  scopes: string[],
  extra: { revokedAt?: string; expiresAt?: string } = {},
) {
  const raw = `kp_live_test${++n}_${"x".repeat(30)}`;
  sqlite
    .prepare(
      `INSERT INTO api_keys (id, label, key_hash, prefix, scopes, revoked_at, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      `key${n}`,
      `Test key ${n}`,
      sha(raw),
      raw.slice(0, 12),
      JSON.stringify(scopes),
      extra.revokedAt ?? null,
      extra.expiresAt ?? null,
      new Date().toISOString(),
    );
  return raw;
}

function seedVariant(
  id: string,
  sku: string,
  onHand: number,
  reserved = 0,
  tracked = 1,
) {
  sqlite
    .prepare(
      `INSERT OR IGNORE INTO shop_products (id, slug, status, created_at, updated_at)
       VALUES (?, ?, 'active', '2026-12-20T02:00:00.000Z', '2026-12-20T02:00:00.000Z')`,
    )
    .run("prd_tee", "sample-tee");
  sqlite
    .prepare(
      `INSERT OR IGNORE INTO shop_product_localizations (product_id, locale, title) VALUES (?, ?, ?)`,
    )
    .run("prd_tee", "en", "Sample tee");
  sqlite
    .prepare(
      `INSERT OR IGNORE INTO shop_product_localizations (product_id, locale, title) VALUES (?, ?, ?)`,
    )
    .run("prd_tee", "th", "เสื้อยืดตัวอย่าง");
  sqlite
    .prepare(
      `INSERT INTO shop_product_variants (id, product_id, sku, status, title_cached, price_satang)
       VALUES (?, 'prd_tee', ?, 'active', ?, 45000)`,
    )
    .run(id, sku, `Variant ${sku}`);
  sqlite
    .prepare(
      `INSERT INTO shop_inventory_items (id, variant_id, tracked) VALUES (?, ?, ?)`,
    )
    .run(`inv_${id}`, id, tracked);
  sqlite
    .prepare(
      `INSERT INTO shop_inventory_levels (item_id, location_id, on_hand, reserved)
       VALUES (?, 'default', ?, ?)`,
    )
    .run(`inv_${id}`, onHand, reserved);
}

function seedOrder(
  id: string,
  opts: {
    updatedAt: string;
    financial?: string;
    status?: string;
    channel?: string;
    billingTaxId?: string;
    attributionJson?: string;
  },
) {
  const billing = opts.billingTaxId
    ? JSON.stringify({
        name: "Buyer",
        entityName: "Example Co., Ltd.",
        taxId: opts.billingTaxId,
        branchCode: "00000",
        line1: "1 Rama IV Rd",
        city: "Bang Rak",
        region: "Bangkok",
        postalCode: "10500",
        countryCode: "TH",
      })
    : null;
  sqlite
    .prepare(
      `INSERT INTO shop_orders (id, order_number, email, status, financial_status, channel,
         subtotal_satang, shipping_satang, total_satang, tax_mode, provider_name, provider_charge_id,
         shipping_address_json, billing_address_json, created_at, updated_at, paid_at, attribution_json)
       VALUES (?, ?, 'buyer@example.com', ?, ?, ?, 90000, 5000, 95000, 'inclusive', 'beam', 'chg_1',
         ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      `KHP-${id}`,
      opts.status ?? "paid",
      opts.financial ?? "paid",
      opts.channel ?? "online_store",
      JSON.stringify({
        name: "สมชาย",
        line1: "99/1",
        city: "Khlong Toei",
        region: "Bangkok",
        postalCode: "10110",
        countryCode: "TH",
        phone: "+66800000000",
      }),
      billing,
      opts.updatedAt,
      opts.updatedAt,
      ["pending", "cancelled"].includes(opts.financial ?? "paid")
        ? null
        : opts.updatedAt,
      opts.attributionJson ?? null,
    );
  sqlite
    .prepare(
      `INSERT INTO shop_order_items (id, order_id, variant_id, quantity, title_snapshot, sku_snapshot,
         price_snapshot_satang, line_subtotal_satang) VALUES (?, ?, 'var_a1', 2, 'Sample tee', 'SKU-A', 45000, 90000)`,
    )
    .run(`oli_${id}`, id);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- response JSON is checked by assertions
type Json = Record<string, any>;

type Handler = (event: never) => Promise<Response> | Response;

async function call(
  handler: Handler,
  opts: {
    key?: string | null;
    method?: string;
    path: string;
    params?: Record<string, string>;
    body?: unknown;
    idem?: string;
  },
) {
  const headers = new Headers({ "content-type": "application/json" });
  if (opts.key) headers.set("authorization", `Bearer ${opts.key}`);
  if (opts.idem) headers.set("idempotency-key", opts.idem);
  const url = new URL(`https://shop.example.com${opts.path}`);
  const request = new Request(url, {
    method: opts.method ?? "GET",
    headers,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  const waits: Promise<unknown>[] = [];
  const res = await handler({
    request,
    url,
    params: opts.params ?? {},
    platform: {
      env: { DB: d1 },
      ctx: {
        waitUntil: (p: Promise<unknown>) => waits.push(p.catch(() => {})),
      },
    },
    locals: { content: { listWebhooksByEvent: async () => [] } },
  } as never);
  await Promise.all(waits);
  const text = await res.text();
  return {
    status: res.status,
    headers: res.headers,
    body: text ? (JSON.parse(text) as Json) : null,
  };
}

/**
 * The fixture and the actual object have the same keys (recursively),
 * in BOTH directions: a fixture key the API no longer returns fails, and
 * so does a new output field nobody added to the contract fixtures, so
 * connector builders see every field the API really sends.
 */
function expectSameKeys(actual: unknown, expected: unknown, path = "$") {
  if (expected && typeof expected === "object" && !Array.isArray(expected)) {
    expect(actual, path).toBeTypeOf("object");
    expect(actual, path).not.toBeNull();
    for (const k of Object.keys(actual as object)) {
      expect(
        Object.keys(expected as object),
        `${path}.${k} is returned by the API but missing from the contract fixture`,
      ).toContain(k);
    }
    for (const k of Object.keys(expected as object)) {
      expect(Object.keys(actual as object), `${path} missing ${k}`).toContain(
        k,
      );
      const ev = (expected as Record<string, unknown>)[k];
      const av = (actual as Record<string, unknown>)[k];
      if (ev !== null && av !== null) expectSameKeys(av, ev, `${path}.${k}`);
    }
  } else if (
    Array.isArray(expected) &&
    expected.length &&
    Array.isArray(actual) &&
    actual.length
  ) {
    expectSameKeys(actual[0], expected[0], `${path}[0]`);
  }
}

beforeEach(() => {
  sqlite = migratedDatabase();
  d1 = d1Shim(sqlite);
});

describe("auth and scopes", () => {
  it("distinguishes missing, unknown, revoked and expired keys", async () => {
    const missing = await call(listOrdersRoute, {
      path: "/api/v1/admin/orders",
    });
    expect(missing.status).toBe(401);
    expect(missing.body?.error.code).toBe("missing_key");
    expect(missing.headers.get("request-id")).toMatch(/^req_/);
    expect(missing.body?.error.request_id).toBe(
      missing.headers.get("request-id"),
    );

    const unknown = await call(listOrdersRoute, {
      key: "kp_live_nope",
      path: "/api/v1/admin/orders",
    });
    expect(unknown.body?.error.code).toBe("invalid_key");

    const revoked = seedKey(["orders:read"], {
      revokedAt: "2026-01-01T00:00:00Z",
    });
    expect(
      (
        await call(listOrdersRoute, {
          key: revoked,
          path: "/api/v1/admin/orders",
        })
      ).body?.error.code,
    ).toBe("key_revoked");
    const expired = seedKey(["orders:read"], {
      expiresAt: "2020-01-01T00:00:00Z",
    });
    expect(
      (
        await call(listOrdersRoute, {
          key: expired,
          path: "/api/v1/admin/orders",
        })
      ).body?.error.code,
    ).toBe("key_expired");
  });

  it("403 insufficient_scope with details.required, matching the error fixture", async () => {
    const key = seedKey(["inventory:read"]);
    seedVariant("var_a1", "SKU-A", 5);
    const res = await call(putInventoryRoute, {
      key,
      method: "PUT",
      path: "/api/v1/admin/inventory/SKU-A",
      params: { sku: "SKU-A" },
      body: { on_hand: 3 },
      idem: "i1",
    });
    expect(res.status).toBe(403);
    expectSameKeys(res.body, fixture("error.example.json"));
    expect(res.body?.error).toMatchObject({
      code: "insufficient_scope",
      details: { required: "inventory:write" },
    });
  });

  it("*:read (content) never grants admin scopes", async () => {
    const key = seedKey(["*:read"]);
    const res = await call(listOrdersRoute, {
      key,
      path: "/api/v1/admin/orders",
    });
    expect(res.status).toBe(403);
    expect(res.body?.error.details.required).toBe("orders:read");
  });

  it("rate limits per key with RateLimit-* headers and 429 Retry-After", async () => {
    const key = seedKey(["products:read"]);
    let last = await call(listProductsRoute, {
      key,
      path: "/api/v1/admin/products",
    });
    expect(last.headers.get("ratelimit-limit")).toBe(
      String(RATE_LIMIT_PER_MINUTE),
    );
    expect(Number(last.headers.get("ratelimit-remaining"))).toBe(
      RATE_LIMIT_PER_MINUTE - 1,
    );
    for (let i = 1; i < RATE_LIMIT_PER_MINUTE; i++) {
      last = await call(listProductsRoute, {
        key,
        path: "/api/v1/admin/products",
      });
    }
    expect(last.status).toBe(200);
    const over = await call(listProductsRoute, {
      key,
      path: "/api/v1/admin/products",
    });
    expect(over.status).toBe(429);
    expect(over.body?.error.code).toBe("rate_limited");
    expect(Number(over.headers.get("retry-after"))).toBeGreaterThan(0);
    // A different key has its own budget.
    const other = seedKey(["products:read"]);
    expect(
      (
        await call(listProductsRoute, {
          key: other,
          path: "/api/v1/admin/products",
        })
      ).status,
    ).toBe(200);
  });
});

describe("orders", () => {
  it("serializes an order with every contract field; customer data needs customers:read", async () => {
    seedVariant("var_a1", "SKU-A", 5);
    const touch = (over: Record<string, unknown>) => ({
      channel: "paid_search",
      source: "google",
      medium: "cpc",
      campaign: "xmas",
      content: "none",
      term: "none",
      referrer_host: "google.com",
      landing_path: "/th/products/tee",
      click_id_type: "gclid",
      click_id: "Cj0KCQ",
      at: "2026-12-20",
      ...over,
    });
    seedOrder("o1", {
      updatedAt: "2026-12-25T04:12:09.000Z",
      billingTaxId: "0105555555555",
      attributionJson: JSON.stringify({
        first_touch: touch({}),
        last_touch: touch({
          channel: "email",
          source: "newsletter",
          medium: "email",
          click_id_type: null,
          click_id: null,
          referrer_host: null,
        }),
        discount_code: "XMAS10",
        referring_article_id: null,
      }),
    });

    const withCustomer = seedKey(["orders:read", "customers:read"]);
    const full = await call(getOrderRoute, {
      key: withCustomer,
      path: "/api/v1/admin/orders/o1",
      params: { id: "o1" },
    });
    expect(full.status).toBe(200);
    expectSameKeys(full.body, fixture("orders.get.paid.json"));
    expect(full.body).toMatchObject({
      order_number: "KHP-o1",
      currency: "THB",
      email: "buyer@example.com",
      amounts: {
        total_satang: 95000,
        net_paid_satang: 95000,
        refunded_satang: 0,
      },
      payment: { provider: "beam", charge_id: "chg_1" },
    });
    expect(full.body?.lines[0]).toMatchObject({
      sku: "SKU-A",
      quantity: 2,
      unit_price_satang: 45000,
    });
    expect(full.body?.tax_invoice_request).toMatchObject({
      tax_id: "0105555555555",
      buyer_name: "Example Co., Ltd.",
      issued_number: null,
    });
    expect(typeof full.body?.tax_invoice_request.address).toBe("string");
    expect(full.body?.attribution).toMatchObject({
      first_touch: {
        channel: "paid_search",
        source: "google",
        click_id_type: "gclid",
        click_id: "Cj0KCQ",
      },
      last_touch: { channel: "email", source: "newsletter", click_id: null },
      discount_code: "XMAS10",
    });

    // By order number too.
    const byNumber = await call(getOrderRoute, {
      key: withCustomer,
      path: "/api/v1/admin/orders/KHP-o1",
      params: { id: "KHP-o1" },
    });
    expect(byNumber.body?.id).toBe("o1");

    const ordersOnly = seedKey(["orders:read"]);
    const redacted = await call(getOrderRoute, {
      key: ordersOnly,
      path: "/api/v1/admin/orders/o1",
      params: { id: "o1" },
    });
    expect(redacted.body).toMatchObject({
      email: null,
      customer: null,
      billing_address: null,
      tax_invoice_request: null,
    });
    expect(redacted.body?.shipping.address).toBeNull();
    // Attribution stays, but the ad click id is customer data.
    expect(redacted.body?.attribution.first_touch).toMatchObject({
      click_id_type: "gclid",
      click_id: null,
    });
    expect(redacted.body?.amounts.total_satang).toBe(95000);
  });

  it("refunds and fulfillments match the partially-refunded fixture shape", async () => {
    seedVariant("var_a1", "SKU-A", 5);
    seedOrder("o1", {
      updatedAt: "2026-12-25T04:12:09.000Z",
      financial: "partially_refunded",
    });
    sqlite
      .prepare(
        `INSERT INTO shop_order_adjustments (id, order_id, kind, amount_satang, reason, created_at)
         VALUES ('adj1', 'o1', 'refund_partial', -45000, 'one returned', '2026-12-27T09:30:00.000Z')`,
      )
      .run();
    sqlite
      .prepare(
        `INSERT INTO shop_fulfillments (id, order_id, carrier, tracking_number, fulfilled_at)
         VALUES ('ful1', 'o1', 'kerry', 'KEX1', '2026-12-25T10:00:00.000Z')`,
      )
      .run();
    const key = seedKey(["orders:read", "customers:read"]);
    const res = await call(getOrderRoute, {
      key,
      path: "/api/v1/admin/orders/o1",
      params: { id: "o1" },
    });
    const fx = fixture("orders.get.partially-refunded.json");
    expectSameKeys(res.body?.refunds[0], { ...fx.refunds[0], lines: null });
    expectSameKeys(res.body?.fulfillments[0], fx.fulfillments[0]);
    expect(res.body?.refunds[0]).toMatchObject({
      seq: 1,
      amount_satang: 45000,
    });
    expect(res.body?.amounts).toMatchObject({
      refunded_satang: 45000,
      net_paid_satang: 50000,
    });
  });

  it("payments[] lists only money that arrived; paid_satang sums it; payment.method is filled (0058)", async () => {
    seedVariant("var_a1", "SKU-A", 5);
    seedOrder("o1", { updatedAt: "2026-12-25T04:12:09.000Z" });
    sqlite
      .prepare(
        `UPDATE shop_orders SET payment_method = 'promptpay' WHERE id = 'o1'`,
      )
      .run();
    const tx = sqlite.prepare(
      `INSERT INTO shop_payment_transactions
         (id, order_id, kind, provider, method, provider_ref, provider_charge_id,
          reference, status, amount_satang, created_at, processed_at, updated_at)
       VALUES (?, 'o1', 'charge', 'beam', ?, ?, ?, 'KHP-o1', ?, 95000, ?, ?, ?)`,
    );
    tx.run(
      "ptx_failed",
      "promptpay",
      "ch_x",
      null,
      "failed",
      "2026-12-25T04:00:00.000Z",
      "2026-12-25T04:01:00.000Z",
      "2026-12-25T04:01:00.000Z",
    );
    tx.run(
      "ptx_ok",
      "promptpay",
      "plink_1",
      "chg_1",
      "succeeded",
      "2026-12-25T04:10:00.000Z",
      "2026-12-25T04:12:09.000Z",
      "2026-12-25T04:12:09.000Z",
    );
    const key = seedKey(["orders:read"]);
    const res = await call(getOrderRoute, {
      key,
      path: "/api/v1/admin/orders/o1",
      params: { id: "o1" },
    });
    expect(res.status).toBe(200);
    const fx = fixture("orders.get.paid.json");
    expectSameKeys(res.body?.payments[0], fx.payments[0]);
    expect(Object.keys(res.body?.payments[0]).sort()).toEqual(
      Object.keys(fx.payments[0]).sort(),
    );
    expect(res.body?.payments).toEqual([
      {
        id: "ptx_ok",
        kind: "charge",
        provider: "beam",
        method: "promptpay",
        status: "succeeded",
        amount_satang: 95000,
        currency: "THB",
        fee_satang: null,
        provider_charge_id: "chg_1",
        reference: "KHP-o1",
        settlement_ref: null,
        captured_at: "2026-12-25T04:12:09.000Z",
        created_at: "2026-12-25T04:10:00.000Z",
        resolved_at: null,
      },
    ]);
    expect(res.body?.amounts).toMatchObject({
      total_satang: 95000,
      paid_satang: 95000,
      net_paid_satang: 95000,
    });
    expect(res.body?.payment).toMatchObject({
      provider: "beam",
      method: "promptpay",
    });

    // The list endpoint carries the same fields.
    const list = await call(listOrdersRoute, {
      key,
      path: "/api/v1/admin/orders",
    });
    expect(list.body?.data[0].payments).toHaveLength(1);
    expect(list.body?.data[0].amounts.paid_satang).toBe(95000);
  });

  it("an order paid by pre-ledger code (paid_at set, no ledger row) still reports its payment", async () => {
    // Exactly what the old markPaid writes once 0058 has already run
    // (Publish migrates before the new Worker is live; a rollback keeps
    // the schema): the order flips to paid, the ledger gets nothing.
    seedVariant("var_a1", "SKU-A", 5);
    seedOrder("o1", { updatedAt: "2026-12-25T04:12:09.000Z" });
    const key = seedKey(["orders:read"]);
    const res = await call(getOrderRoute, {
      key,
      path: "/api/v1/admin/orders/o1",
      params: { id: "o1" },
    });
    expect(res.status).toBe(200);
    expect(res.body?.financial_status).toBe("paid");
    expect(res.body?.amounts).toMatchObject({
      total_satang: 95000,
      net_paid_satang: 95000,
      paid_satang: 95000,
    });
    expect(res.body?.payments).toEqual([
      expect.objectContaining({
        kind: "charge",
        provider: "beam",
        status: "succeeded",
        amount_satang: 95000,
        provider_charge_id: "chg_1",
        reference: "KHP-o1",
      }),
    ]);
    // The list endpoint agrees, and reading again adds nothing.
    const list = await call(listOrdersRoute, {
      key,
      path: "/api/v1/admin/orders",
    });
    expect(list.body?.data[0].amounts.paid_satang).toBe(95000);
    expect(list.body?.data[0].payments).toHaveLength(1);
  });

  it("an unapplied capture is listed and counted in unapplied_satang until resolved (0059)", async () => {
    seedVariant("var_a1", "SKU-A", 5);
    seedOrder("o1", {
      updatedAt: "2026-12-25T05:07:31.000Z",
      financial: "cancelled",
      status: "cancelled",
    });
    sqlite
      .prepare(`UPDATE shop_orders SET paid_at = NULL WHERE id = 'o1'`)
      .run();
    sqlite
      .prepare(
        `INSERT INTO shop_payment_transactions
           (id, order_id, kind, provider, method, provider_ref, provider_charge_id,
            reference, status, amount_satang, note, created_at, processed_at, updated_at)
         VALUES ('ptx_u', 'o1', 'charge', 'beam', 'promptpay', 'chg_late', 'chg_late',
            'KHP-o1', 'unapplied', 95000, 'paid after cancel',
            '2026-12-25T04:12:00.000Z', '2026-12-25T05:07:31.000Z', '2026-12-25T05:07:31.000Z')`,
      )
      .run();
    const key = seedKey(["orders:read"]);
    const get = () =>
      call(getOrderRoute, {
        key,
        path: "/api/v1/admin/orders/o1",
        params: { id: "o1" },
      });
    const res = await get();
    const fx = fixture("orders.get.refund-due.json");
    expectSameKeys(res.body, fx);
    expect(res.body?.financial_status).toBe("cancelled");
    expect(res.body?.amounts).toMatchObject({
      paid_satang: 0,
      net_paid_satang: 0,
      unapplied_satang: 95000,
    });
    expect(res.body?.payments).toEqual([
      expect.objectContaining({
        id: "ptx_u",
        status: "unapplied",
        amount_satang: 95000,
        provider_charge_id: "chg_late",
        resolved_at: null,
      }),
    ]);

    sqlite
      .prepare(
        `UPDATE shop_payment_transactions SET resolved_at = '2026-12-26T00:00:00.000Z' WHERE id = 'ptx_u'`,
      )
      .run();
    const after = await get();
    expect(after.body?.amounts.unapplied_satang).toBe(0);
    expect(after.body?.payments[0].resolved_at).toBe(
      "2026-12-26T00:00:00.000Z",
    );
  });

  it("404 for an unknown order", async () => {
    const key = seedKey(["orders:read"]);
    const res = await call(getOrderRoute, {
      key,
      path: "/api/v1/admin/orders/x",
      params: { id: "x" },
    });
    expect(res.status).toBe(404);
    expect(res.body?.error.code).toBe("not_found");
  });

  it("paginates newest-first by default and oldest-first with updated_since, with stable ties", async () => {
    seedVariant("var_a1", "SKU-A", 5);
    seedOrder("a", { updatedAt: "2026-12-25T01:00:00.000Z" });
    seedOrder("b", { updatedAt: "2026-12-25T02:00:00.000Z" });
    seedOrder("c", { updatedAt: "2026-12-25T02:00:00.000Z" });
    seedOrder("d", { updatedAt: "2026-12-25T03:00:00.000Z" });
    const key = seedKey(["orders:read"]);

    const p1 = await call(listOrdersRoute, {
      key,
      path: "/api/v1/admin/orders?limit=2",
    });
    expectSameKeys(p1.body, { data: [], has_more: true, next_cursor: "x" });
    expect(p1.body?.data.map((o: { id: string }) => o.id)).toEqual(["d", "c"]);
    expect(p1.body?.has_more).toBe(true);
    const p2 = await call(listOrdersRoute, {
      key,
      path: `/api/v1/admin/orders?limit=2&cursor=${p1.body?.next_cursor}`,
    });
    expect(p2.body?.data.map((o: { id: string }) => o.id)).toEqual(["b", "a"]);
    expect(p2.body?.has_more).toBe(false);
    expect(p2.body?.next_cursor).toBeNull();

    const since = "2026-12-25T02:00:00Z";
    const s1 = await call(listOrdersRoute, {
      key,
      path: `/api/v1/admin/orders?updated_since=${since}&limit=2`,
    });
    expect(s1.body?.data.map((o: { id: string }) => o.id)).toEqual(["b", "c"]);
    const s2 = await call(listOrdersRoute, {
      key,
      path: `/api/v1/admin/orders?updated_since=${since}&limit=2&cursor=${s1.body?.next_cursor}`,
    });
    expect(s2.body?.data.map((o: { id: string }) => o.id)).toEqual(["d"]);

    // A newest-first cursor can't be replayed in updated_since mode.
    const mixed = await call(listOrdersRoute, {
      key,
      path: `/api/v1/admin/orders?updated_since=${since}&cursor=${p1.body?.next_cursor}`,
    });
    expect(mixed.status).toBe(400);
  });

  it("filters by financial_status and channel (with exclusions); validates params", async () => {
    seedVariant("var_a1", "SKU-A", 5);
    seedOrder("web", { updatedAt: "2026-12-25T01:00:00.000Z" });
    seedOrder("pos", {
      updatedAt: "2026-12-25T02:00:00.000Z",
      channel: "tonbab_pos",
    });
    seedOrder("unpaid", {
      updatedAt: "2026-12-25T03:00:00.000Z",
      financial: "pending",
      status: "pending",
    });
    const key = seedKey(["orders:read"]);
    const ids = async (q: string) =>
      (
        await call(listOrdersRoute, { key, path: `/api/v1/admin/orders?${q}` })
      ).body?.data.map((o: { id: string }) => o.id);
    expect(await ids("financial_status=paid")).toEqual(["pos", "web"]);
    expect(await ids("channel=-tonbab_pos")).toEqual(["unpaid", "web"]);
    expect(await ids("channel=tonbab_pos")).toEqual(["pos"]);

    for (const bad of [
      "limit=0",
      "limit=101",
      "limit=abc",
      "updated_since=yesterday",
      "cursor=%%%",
      "financial_status=bogus",
    ]) {
      const res = await call(listOrdersRoute, {
        key,
        path: `/api/v1/admin/orders?${bad}`,
      });
      expect(res.status, bad).toBe(400);
      expect(res.body?.error.code, bad).toBe("invalid_request");
    }
  });
});

describe("fulfillments", () => {
  it("fulfils a paid order once; a retry with a new key is a no-op 200", async () => {
    seedVariant("var_a1", "SKU-A", 5);
    seedOrder("o1", { updatedAt: "2026-12-25T04:12:09.000Z" });
    const key = seedKey(["fulfillments:write"]);
    const body = {
      ...fixture("fulfillments.post.request.json"),
      notify_customer: false,
    };
    const first = await call(fulfilRoute, {
      key,
      method: "POST",
      path: "/api/v1/admin/orders/o1/fulfillments",
      params: { id: "o1" },
      body,
      idem: "f1",
    });
    expect(first.status).toBe(201);
    expect(first.body?.fulfillment_status).toBe("fulfilled");
    expect(first.body?.fulfillments[0]).toMatchObject({
      carrier: "kerry",
      tracking_number: "KEX1234567890",
    });
    // customer data hidden without customers:read
    expect(first.body?.email).toBeNull();

    const again = await call(fulfilRoute, {
      key,
      method: "POST",
      path: "/api/v1/admin/orders/o1/fulfillments",
      params: { id: "o1" },
      body,
      idem: "f2",
    });
    expect(again.status).toBe(200);
    expect(again.body?.fulfillments).toHaveLength(1);
    const audit = sqlite
      .prepare(
        `SELECT COUNT(*) AS c FROM audit_log WHERE action = 'order.fulfilled'`,
      )
      .get() as {
      c: number;
    };
    expect(audit.c).toBe(1);
  });

  it("409 for an unpaid order; 400 for partial line_ids", async () => {
    seedVariant("var_a1", "SKU-A", 5);
    seedOrder("o1", {
      updatedAt: "2026-12-25T04:12:09.000Z",
      financial: "pending",
      status: "pending",
    });
    const key = seedKey(["fulfillments:write"]);
    const unpaid = await call(fulfilRoute, {
      key,
      method: "POST",
      path: "/api/v1/admin/orders/o1/fulfillments",
      params: { id: "o1" },
      body: { carrier: "kerry" },
      idem: "u1",
    });
    expect(unpaid.status).toBe(409);
    const partial = await call(fulfilRoute, {
      key,
      method: "POST",
      path: "/api/v1/admin/orders/o1/fulfillments",
      params: { id: "o1" },
      body: { line_ids: ["oli_o1"] },
      idem: "u2",
    });
    expect(partial.status).toBe(400);
  });
});

describe("products and inventory", () => {
  it("embeds the gallery as images[] in order, matching the fixture", async () => {
    seedVariant("var_a1", "SKU-A", 1);
    sqlite.exec(`INSERT INTO shop_product_media (product_id, media_id, position, alt) VALUES
      ('prd_tee', 'med_b', 1, NULL), ('prd_tee', 'med_a', 0, 'Front')`);
    const key = seedKey(["products:read"]);
    const list = await call(listProductsRoute, {
      key,
      path: "/api/v1/admin/products",
    });
    expectSameKeys(list.body, fixture("products.list.json"));
    expect(list.body?.data[0].images).toEqual([
      { media_id: "med_a", position: 0, alt: "Front", url: "/api/media/med_a" },
      { media_id: "med_b", position: 1, alt: null, url: "/api/media/med_b" },
    ]);
  });

  it("lists products and reads one by id or handle, matching the products fixture", async () => {
    seedVariant("var_a1", "SKU-A", 37, 2);
    seedVariant("var_a2", "SKU-B", 0);
    const key = seedKey(["products:read"]);
    const list = await call(listProductsRoute, {
      key,
      path: "/api/v1/admin/products",
    });
    expectSameKeys(list.body, fixture("products.list.json"));
    expect(list.body?.data[0].variants).toHaveLength(2);
    // No gallery and no featured image: an empty list, never missing.
    expect(list.body?.data[0].images).toEqual([]);
    expect(list.body?.data[0].variants[0].inventory).toEqual({
      tracked: true,
      on_hand: 37,
      reserved: 2,
      available: 35,
    });
    const bySku = await call(listProductsRoute, {
      key,
      path: "/api/v1/admin/products?sku=SKU-B",
    });
    expect(bySku.body?.data).toHaveLength(1);
    const byHandle = await call(getProductRoute, {
      key,
      path: "/api/v1/admin/products/sample-tee",
      params: { id: "sample-tee" },
    });
    expect(byHandle.body?.id).toBe("prd_tee");
  });

  it("lists inventory, matching the inventory fixture", async () => {
    seedVariant("var_a1", "SKU-A", 37, 2);
    seedVariant("var_b7", "SKU-B", 4, 1);
    const key = seedKey(["inventory:read"]);
    const res = await call(listInventoryRoute, {
      key,
      path: "/api/v1/admin/inventory?sku=SKU-A,SKU-B",
    });
    expectSameKeys(res.body, fixture("inventory.list.json"));
    expect(res.body?.data).toHaveLength(2);
    expect(
      res.body?.data.find((r: { sku: string }) => r.sku === "SKU-A"),
    ).toMatchObject({
      on_hand: 37,
      available: 35,
    });
    expect(res.body?.data[0].updated_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it("PUT sets absolute on_hand; stale observed_at is ignored; replays are idempotent", async () => {
    seedVariant("var_a1", "SKU-A", 37, 2);
    const key = seedKey(["inventory:write"]);
    const put = (body: unknown, idem: string) =>
      call(putInventoryRoute, {
        key,
        method: "PUT",
        path: "/api/v1/admin/inventory/SKU-A",
        params: { sku: "SKU-A" },
        body,
        idem,
      });

    const req = fixture("inventory.put.request.json");
    const first = await put(req, "k1");
    expect(first.status).toBe(200);
    expectSameKeys(first.body, fixture("inventory.put.response.json"));
    expect(first.body).toMatchObject({
      on_hand: 40,
      previous_on_hand: 37,
      available: 38,
      applied: true,
    });

    const replay = await put(req, "k1");
    expect(replay.headers.get("idempotent-replayed")).toBe("true");
    expect(replay.body).toEqual(first.body);

    const reused = await put({ ...req, on_hand: 1 }, "k1");
    expect(reused.status).toBe(422);
    expect(reused.body?.error.code).toBe("idempotency_key_reused");

    const stale = await put(
      { on_hand: 5, observed_at: "2026-12-25T05:00:00Z" },
      "k2",
    );
    expectSameKeys(stale.body, fixture("inventory.put.stale.response.json"));
    expect(stale.body).toMatchObject({
      applied: false,
      reason: "stale_observed_at",
      on_hand: 40,
      previous_on_hand: 40,
    });

    const missingKey = await call(putInventoryRoute, {
      key,
      method: "PUT",
      path: "/api/v1/admin/inventory/SKU-A",
      params: { sku: "SKU-A" },
      body: req,
    });
    expect(missingKey.status).toBe(400);

    const audits = sqlite
      .prepare(
        `SELECT COUNT(*) AS c FROM audit_log WHERE action = 'inventory.adjusted'`,
      )
      .get() as { c: number };
    expect(audits.c).toBe(1);
  });

  it("PUT: 404 sku_not_found, 409 not_tracked, 400 bad on_hand", async () => {
    seedVariant("var_u", "SKU-U", 3, 0, 0);
    const key = seedKey(["inventory:write"]);
    const put = (sku: string, body: unknown, idem: string) =>
      call(putInventoryRoute, {
        key,
        method: "PUT",
        path: `/api/v1/admin/inventory/${sku}`,
        params: { sku },
        body,
        idem,
      });
    expect((await put("NOPE", { on_hand: 1 }, "a")).body?.error.code).toBe(
      "sku_not_found",
    );
    expect((await put("SKU-U", { on_hand: 1 }, "b")).body?.error.code).toBe(
      "not_tracked",
    );
    expect((await put("SKU-U", { on_hand: -1 }, "c")).status).toBe(400);
    expect((await put("SKU-U", { on_hand: 1.5 }, "d")).status).toBe(400);
  });

  it("bulk PUT reports per-item results and caps at 100 items", async () => {
    seedVariant("var_a1", "SKU-A", 1);
    seedVariant("var_b7", "SKU-B", 1);
    const key = seedKey(["inventory:write"]);
    const res = await call(bulkInventoryRoute, {
      key,
      method: "PUT",
      path: "/api/v1/admin/inventory",
      body: {
        items: [
          { sku: "SKU-A", on_hand: 10 },
          { sku: "NOPE", on_hand: 1 },
          { sku: "SKU-B", on_hand: 20 },
        ],
      },
      idem: "bulk1",
    });
    expect(res.status).toBe(200);
    expect(res.body?.results).toEqual([
      { sku: "SKU-A", applied: true },
      {
        sku: "NOPE",
        applied: false,
        error: { code: "sku_not_found", message: expect.any(String) },
      },
      { sku: "SKU-B", applied: true },
    ]);
    const tooMany = await call(bulkInventoryRoute, {
      key,
      method: "PUT",
      path: "/api/v1/admin/inventory",
      body: {
        items: Array.from({ length: 101 }, () => ({
          sku: "SKU-A",
          on_hand: 1,
        })),
      },
      idem: "bulk2",
    });
    expect(tooMany.status).toBe(413);
  });

  it("stock changes from the shop bump inventory updated_at (trigger)", async () => {
    seedVariant("var_a1", "SKU-A", 5);
    sqlite
      .prepare(
        `UPDATE shop_inventory_levels SET updated_at = '2000-01-01T00:00:00.000Z'`,
      )
      .run();
    sqlite
      .prepare(
        `UPDATE shop_inventory_levels SET on_hand = 4 WHERE item_id = 'inv_var_a1'`,
      )
      .run();
    const row = sqlite
      .prepare(`SELECT updated_at FROM shop_inventory_levels`)
      .get() as { updated_at: string };
    expect(row.updated_at > "2026-01-01").toBe(true);
  });
});
