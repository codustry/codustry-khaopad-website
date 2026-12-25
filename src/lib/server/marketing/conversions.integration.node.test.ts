import { beforeEach, describe, expect, it, vi } from "vitest";
import type Database from "better-sqlite3";
import { d1Shim, migratedDatabase } from "$lib/server/testing/sqlite-d1";
import { sha256Hex } from "$lib/server/consent";
import {
  buildOrderConsent,
  type OrderConsentSnapshot,
} from "$lib/server/consent/order";
import { consentRecordFor } from "$lib/server/consent";
import {
  captureConversionContext,
  enqueuePurchaseConversion,
  flushConversions,
  normalizePhoneForHash,
} from "./conversions";

/**
 * Server-side conversions against REAL SQLite with the REAL migrations
 * (0054 order consent snapshot, 0056 conversion_outbox).
 */
let sqlite: Database.Database;
let db: D1Database;
const NOW = new Date("2026-12-25T10:00:00.000Z");
const SECRETS = {
  META_CAPI_TOKEN: "meta-token",
  TIKTOK_EVENTS_TOKEN: "tt-token",
  GA4_API_SECRET: "ga-secret",
};

function setPixels() {
  const put = sqlite.prepare(
    "INSERT INTO site_settings (key, value, updated_at) VALUES (?, ?, '2026-12-01')",
  );
  // As the settings page stores them: JSON-quoted strings.
  put.run("pixelGa4Id", '"G-TEST1234"');
  put.run("pixelMetaId", '"1234567890123456"');
  put.run("pixelTiktokId", '"CTEST1234567890"');
  put.run("pixelLineTagId", '"11111111-2222-3333-4444-555555555555"');
}

function snapshot(
  analytics: boolean,
  marketing: boolean,
): OrderConsentSnapshot {
  return buildOrderConsent(
    consentRecordFor(
      { analytics, marketing, personalisation: false },
      "1",
      null,
    ),
    false,
    "1",
  );
}

function insertOrder(
  id: string,
  consent: OrderConsentSnapshot | null,
  paid = true,
) {
  sqlite
    .prepare(
      `INSERT INTO shop_orders (id, order_number, email, status, financial_status, subtotal_satang,
         total_satang, shipping_address_json, marketing_consent_json, created_at, updated_at, paid_at)
       VALUES (?, ?, 'Buyer@Example.com', ?, ?, 115000, 115000, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      `KHP-${id}`,
      paid ? "paid" : "pending",
      paid ? "paid" : "pending",
      JSON.stringify({ phone: "081 234 5678" }),
      consent ? JSON.stringify(consent) : null,
      NOW.toISOString(),
      NOW.toISOString(),
      paid ? NOW.toISOString() : null,
    );
  sqlite
    .prepare(
      `INSERT INTO shop_order_items (id, order_id, variant_id, quantity, title_snapshot,
         price_snapshot_satang, line_subtotal_satang)
       VALUES (?, ?, 'var_1', 1, 'Pen', 115000, 115000)`,
    )
    .run(`li-${id}`, id);
}

const cookies = (m: Record<string, string>) => ({ get: (k: string) => m[k] });
const req = new Request("https://shop.example/api/shop/checkout/start", {
  headers: { "cf-connecting-ip": "203.0.113.9", "user-agent": "UA/1.0" },
});

function okFetch() {
  return vi.fn(async () => new Response("{}", { status: 200 }));
}

function outbox() {
  return sqlite.prepare("SELECT * FROM conversion_outbox").all() as Array<
    Record<string, unknown>
  >;
}

beforeEach(() => {
  sqlite = migratedDatabase();
  // Order lines reference catalogue variants; the catalogue is not
  // under test here.
  sqlite.pragma("foreign_keys = OFF");
  db = d1Shim(sqlite);
  setPixels();
});

describe("capture and enqueue", () => {
  it("queues nothing without analytics or marketing consent", async () => {
    const ctx = captureConversionContext(
      snapshot(false, false),
      cookies({ _fbp: "fb.1.1.2" }),
      req,
      "https://shop.example/en/checkout",
    );
    expect(ctx).toBeNull();
    expect(
      await enqueuePurchaseConversion(db, {
        orderId: "o1",
        orderNumber: "KHP-o1",
        context: ctx,
      }),
    ).toBe(false);
    expect(outbox()).toHaveLength(0);
  });

  it("captures IP, UA and ad cookies only with marketing consent", () => {
    const c = cookies({
      _ga: "GA1.1.111.222",
      _fbp: "fb.1.1.2",
      _ttp: "ttp1",
    });
    const analyticsOnly = captureConversionContext(
      snapshot(true, false),
      c,
      req,
      "u",
    )!;
    expect(analyticsOnly).toEqual({ sourceUrl: "u", gaClientId: "111.222" });
    const both = captureConversionContext(snapshot(true, true), c, req, "u")!;
    expect(both).toMatchObject({
      fbp: "fb.1.1.2",
      ttp: "ttp1",
      ip: "203.0.113.9",
      userAgent: "UA/1.0",
    });
  });

  it("is idempotent per order", async () => {
    const ctx = { sourceUrl: "u" };
    expect(
      await enqueuePurchaseConversion(db, {
        orderId: "o1",
        orderNumber: "N1",
        context: ctx,
      }),
    ).toBe(true);
    expect(
      await enqueuePurchaseConversion(db, {
        orderId: "o1",
        orderNumber: "N1",
        context: ctx,
      }),
    ).toBe(false);
    expect(outbox()[0].event_id).toBe("purchase-N1");
  });
});

describe("flush", () => {
  async function queue(id: string, consent: OrderConsentSnapshot, paid = true) {
    insertOrder(id, consent, paid);
    await enqueuePurchaseConversion(db, {
      orderId: id,
      orderNumber: `KHP-${id}`,
      context: captureConversionContext(
        consent,
        cookies({ _fbp: "fb.1.1.2", _ga: "GA1.1.111.222" }),
        req,
        "https://shop.example/en/checkout",
      ),
      now: NOW,
    });
  }

  it("waits for payment, then sends Meta, GA4 and TikTok with the shared event id", async () => {
    await queue("o1", snapshot(true, true), false);
    const f = okFetch();
    await flushConversions({ DB: db, ...SECRETS }, { now: NOW, fetch: f });
    expect(f).not.toHaveBeenCalled();
    expect(outbox()[0].status).toBe("pending");

    sqlite
      .prepare(
        "UPDATE shop_orders SET financial_status = 'paid', status = 'paid', paid_at = ? WHERE id = 'o1'",
      )
      .run(NOW.toISOString());
    const res = await flushConversions(
      { DB: db, ...SECRETS },
      { now: NOW, fetch: f },
    );
    expect(res.sent).toBe(1);
    expect(f).toHaveBeenCalledTimes(3);
    const calls = f.mock.calls as unknown as Array<[string, RequestInit]>;
    const byHost = (h: string) => calls.find(([u]) => u.includes(h))!;

    const [metaUrl, metaInit] = byHost("graph.facebook.com");
    expect(metaUrl).toMatch(
      /\/1234567890123456\/events\?access_token=meta-token$/,
    );
    const meta = JSON.parse(String(metaInit.body)).data[0];
    expect(meta).toMatchObject({
      event_name: "Purchase",
      event_id: "purchase-KHP-o1",
      action_source: "website",
      event_source_url: "https://shop.example/en/checkout",
      custom_data: {
        currency: "THB",
        value: 1150,
        order_id: "KHP-o1",
        content_ids: ["var_1"],
      },
    });
    expect(meta.user_data.em).toEqual([await sha256Hex("buyer@example.com")]);
    expect(meta.user_data.ph).toEqual([await sha256Hex("66812345678")]);
    expect(meta.user_data).toMatchObject({
      client_ip_address: "203.0.113.9",
      client_user_agent: "UA/1.0",
      fbp: "fb.1.1.2",
    });
    expect(JSON.stringify(meta)).not.toContain("buyer@example.com");

    const [gaUrl, gaInit] = byHost("google-analytics.com");
    expect(gaUrl).toContain("measurement_id=G-TEST1234");
    const ga = JSON.parse(String(gaInit.body));
    expect(ga.client_id).toBe("111.222");
    expect(ga.events[0]).toMatchObject({
      name: "purchase",
      params: {
        transaction_id: "KHP-o1",
        event_id: "purchase-KHP-o1",
        value: 1150,
      },
    });
    expect(JSON.stringify(ga)).not.toMatch(
      /"em"|phone|user_data|buyer@|203\.0/,
    );

    const [, ttInit] = byHost("business-api.tiktok.com");
    expect((ttInit.headers as Record<string, string>)["Access-Token"]).toBe(
      "tt-token",
    );
    const tt = JSON.parse(String(ttInit.body));
    expect(tt).toMatchObject({
      event_source: "web",
      event_source_id: "CTEST1234567890",
    });
    expect(tt.data[0]).toMatchObject({
      event: "CompletePayment",
      event_id: "purchase-KHP-o1",
      user: { email: await sha256Hex("buyer@example.com") },
    });
    expect(tt.data[0].user.phone).toBe(await sha256Hex("+66812345678"));
    expect(outbox()[0].status).toBe("sent");
    // Matching data is dropped once the row is done.
    expect(outbox()[0].context_json).toBeNull();

    // Already sent: a second flush sends nothing.
    await flushConversions({ DB: db, ...SECRETS }, { now: NOW, fetch: f });
    expect(f).toHaveBeenCalledTimes(3);
  });

  it("sends the feed's catalog item id (SKU when set, else variant id) to every platform", async () => {
    await queue("o9", snapshot(true, true));
    // A second line whose variant has a SKU: the product feeds list it
    // as PEN-BRASS-M, so the events must say PEN-BRASS-M too.
    sqlite
      .prepare(
        `INSERT INTO shop_order_items (id, order_id, variant_id, sku_snapshot, quantity, title_snapshot,
           price_snapshot_satang, line_subtotal_satang)
         VALUES ('li-o9-b', 'o9', 'var_pen', 'PEN-BRASS-M', 1, 'Brass pen', 50000, 50000)`,
      )
      .run();
    const f = okFetch();
    await flushConversions({ DB: db, ...SECRETS }, { now: NOW, fetch: f });
    const calls = f.mock.calls as unknown as Array<[string, RequestInit]>;
    const body = (h: string) =>
      JSON.parse(String(calls.find(([u]) => u.includes(h))![1].body));
    const meta = body("graph.facebook.com").data[0].custom_data;
    expect([...meta.content_ids].sort()).toEqual(["PEN-BRASS-M", "var_1"]);
    expect(meta.contents.map((c: { id: string }) => c.id).sort()).toEqual([
      "PEN-BRASS-M",
      "var_1",
    ]);
    const ga = body("google-analytics.com").events[0].params.items;
    expect(ga.map((i: { item_id: string }) => i.item_id).sort()).toEqual([
      "PEN-BRASS-M",
      "var_1",
    ]);
    const tt = body("business-api.tiktok.com").data[0].properties.contents;
    expect(tt.map((c: { content_id: string }) => c.content_id).sort()).toEqual([
      "PEN-BRASS-M",
      "var_1",
    ]);
  });

  it("analytics-only consent: GA4 only, no hashed identifiers anywhere", async () => {
    await queue("o2", snapshot(true, false));
    const f = okFetch();
    await flushConversions({ DB: db, ...SECRETS }, { now: NOW, fetch: f });
    expect(f).toHaveBeenCalledTimes(1);
    const [[url, init]] = f.mock.calls as unknown as Array<
      [string, RequestInit]
    >;
    expect(url).toContain("google-analytics.com");
    expect(String(init.body)).not.toContain(
      await sha256Hex("buyer@example.com"),
    );
  });

  it("never sends when the order has no consent, even if a row exists", async () => {
    insertOrder("o3", null);
    await enqueuePurchaseConversion(db, {
      orderId: "o3",
      orderNumber: "KHP-o3",
      context: { sourceUrl: "u" },
    });
    const f = okFetch();
    const res = await flushConversions(
      { DB: db, ...SECRETS },
      { now: NOW, fetch: f },
    );
    expect(f).not.toHaveBeenCalled();
    expect(res.skipped).toBe(1);
    expect(outbox()[0]).toMatchObject({
      status: "skipped",
      last_error: "no consent",
    });
  });

  it("sends nothing without the server-side secrets", async () => {
    await queue("o4", snapshot(true, true));
    const f = okFetch();
    await flushConversions({ DB: db }, { now: NOW, fetch: f });
    expect(f).not.toHaveBeenCalled();
    expect(outbox()[0].status).toBe("skipped");
  });

  it("retries only the failed destination, with backoff", async () => {
    await queue("o5", snapshot(true, true));
    const f = vi.fn(async (url: string) =>
      url.includes("tiktok")
        ? new Response("busy", { status: 503 })
        : new Response("{}", { status: 200 }),
    );
    const first = await flushConversions(
      { DB: db, ...SECRETS },
      { now: NOW, fetch: f as never },
    );
    expect(first.retried).toBe(1);
    const row = outbox()[0];
    expect(row.status).toBe("pending");
    expect(String(row.next_attempt_at) > NOW.toISOString()).toBe(true);
    // Not due yet.
    await flushConversions(
      { DB: db, ...SECRETS },
      { now: NOW, fetch: f as never },
    );
    expect(f).toHaveBeenCalledTimes(3);
    // Due: only TikTok is retried.
    const later = new Date(NOW.getTime() + 10 * 60_000);
    const ok = okFetch();
    const second = await flushConversions(
      { DB: db, ...SECRETS },
      { now: later, fetch: ok },
    );
    expect(second.sent).toBe(1);
    expect(ok).toHaveBeenCalledTimes(1);
    expect(String((ok.mock.calls[0] as unknown as [string])[0])).toContain(
      "tiktok",
    );
  });

  it("skips orders that were cancelled before payment", async () => {
    await queue("o6", snapshot(true, true), false);
    sqlite
      .prepare(
        "UPDATE shop_orders SET financial_status = 'cancelled' WHERE id = 'o6'",
      )
      .run();
    const f = okFetch();
    await flushConversions({ DB: db, ...SECRETS }, { now: NOW, fetch: f });
    expect(f).not.toHaveBeenCalled();
    expect(outbox()[0].status).toBe("skipped");
  });
});

describe("phone normalisation", () => {
  it("turns Thai national numbers into country-code digits", () => {
    expect(normalizePhoneForHash("081-234-5678")).toBe("66812345678");
    expect(normalizePhoneForHash("+66 81 234 5678")).toBe("66812345678");
    expect(normalizePhoneForHash("abc")).toBeNull();
    expect(normalizePhoneForHash(null)).toBeNull();
  });
});
