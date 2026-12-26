/**
 * Tonbab connector, Khao Pad side, end to end against the real
 * migrations: pairing code, handshake (activate/deactivate/health),
 * pairing_expired, regenerate and disconnect revocation, the stock-owner
 * switch, no-echo, and the thin event_v1 webhook body (checked against
 * the shared contract fixture shape).
 */
import Database from "better-sqlite3";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { D1ContentProvider } from "$lib/server/content/providers/d1";
import { d1Shim, migratedDatabase } from "$lib/server/testing/sqlite-d1";
import { getSecret } from "$lib/server/secrets/service";
import {
  signatureHeaderV2,
  verifySignatureV2,
} from "$lib/server/webhooks/signature";
import { POST as posPushRoute } from "../../../routes/api/sync/tonbab/+server";
import { dispatchEvent } from "$lib/server/webhooks";
import {
  createTonbabPairing,
  decodePairingCode,
  disconnectConnector,
  getActiveConnectorByKind,
  getConnector,
  setCapabilities,
  setPaused,
  grantTonbabDiscountAccess,
  stockOwner,
  TONBAB_DISCOUNT_EVENTS,
  TONBAB_SCOPES,
} from "./index";
import { POST as activateRoute } from "../../../routes/api/v1/admin/connectors/[id]/activate/+server";
import { POST as deactivateRoute } from "../../../routes/api/v1/admin/connectors/[id]/deactivate/+server";
import { GET as healthRoute } from "../../../routes/api/v1/admin/connectors/[id]/health/+server";
import { PUT as putInventoryRoute } from "../../../routes/api/v1/admin/inventory/[sku]/+server";
import { GET as listOrdersRoute } from "../../../routes/api/v1/admin/orders/+server";

const FIXTURES = new URL(
  "../../../../contracts/connectors/fixtures/",
  import.meta.url,
).pathname;

let sqlite: Database.Database;
let d1: D1Database;
let content: D1ContentProvider;
let env: App.Platform["env"];
type Call = { url: string; headers: Record<string, string>; body: string };
let calls: Call[];

const SITE = {
  siteUrl: "https://shop.example.com",
  siteName: "Example shop",
  actorId: "admin1",
};

function seedAdmin() {
  sqlite
    .prepare(
      `INSERT INTO users (id, name, email, email_verified, role, created_at, updated_at)
       VALUES ('admin1', 'Admin', 'admin@example.com', 1, 'super_admin', '2026-01-01', '2026-01-01')`,
    )
    .run();
}

function seedVariant(id: string, sku: string, onHand: number) {
  sqlite
    .prepare(
      `INSERT OR IGNORE INTO shop_products (id, slug, status, created_at, updated_at)
       VALUES ('p1', 'p1', 'active', '2026-01-01', '2026-01-01')`,
    )
    .run();
  sqlite
    .prepare(
      `INSERT INTO shop_product_variants (id, product_id, sku, status, title_cached, price_satang)
       VALUES (?, 'p1', ?, 'active', 'V', 1000)`,
    )
    .run(id, sku);
  sqlite
    .prepare(
      `INSERT INTO shop_inventory_items (id, variant_id, tracked) VALUES (?, ?, 1)`,
    )
    .run(`inv_${id}`, id);
  sqlite
    .prepare(
      `INSERT INTO shop_inventory_levels (item_id, location_id, on_hand, reserved) VALUES (?, 'default', ?, 0)`,
    )
    .run(`inv_${id}`, onHand);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- response JSON is checked by assertions
type Json = Record<string, any>;

async function call(
  handler: (e: never) => Promise<Response> | Response,
  opts: {
    key: string;
    method?: string;
    path: string;
    params?: Record<string, string>;
    body?: unknown;
    idem?: string;
  },
) {
  const headers = new Headers({
    "content-type": "application/json",
    authorization: `Bearer ${opts.key}`,
  });
  if (opts.idem) headers.set("idempotency-key", opts.idem);
  const url = new URL(`https://shop.example.com${opts.path}`);
  const res = await handler({
    request: new Request(url, {
      method: opts.method ?? "GET",
      headers,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    }),
    url,
    params: opts.params ?? {},
    platform: { env },
    locals: { content },
  } as never);
  const text = await res.text();
  return {
    status: res.status,
    body: (text ? JSON.parse(text) : null) as Json,
  };
}

/** Wait for fire-and-forget deliveries started by the code under test. */
async function settle() {
  for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 5));
}

async function pairAndActivate() {
  const pairing = await createTonbabPairing({ env, content }, SITE);
  const decoded = decodePairingCode(pairing.code)!;
  const res = await call(activateRoute, {
    key: decoded.api_key as string,
    method: "POST",
    path: `/api/v1/admin/connectors/${pairing.connectorId}/activate`,
    params: { id: pairing.connectorId },
    body: {
      webhook_url: "https://hooks.tonbab.example/khaopad/tok_1",
      tonbab: {
        tenant_id: "t1",
        company_name: "Codustry",
        channel_store_id: "cs1",
      },
    },
  });
  await settle();
  return { pairing, decoded, res };
}

beforeEach(() => {
  sqlite = migratedDatabase();
  d1 = d1Shim(sqlite);
  content = new D1ContentProvider(d1);
  env = {
    DB: d1,
    BETTER_AUTH_SECRET: "test-master-secret-0123456789abcdef",
  } as unknown as App.Platform["env"];
  seedAdmin();
  calls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      calls.push({
        url,
        headers: init.headers as Record<string, string>,
        body: String(init.body),
      });
      return new Response("ok", { status: 200 });
    }),
  );
});

afterEach(() => vi.unstubAllGlobals());

describe("pairing code", () => {
  it("bundles a scoped expiring key, both secrets and the connector id", async () => {
    const now = new Date("2026-12-25T03:00:00Z");
    const p = await createTonbabPairing({ env, content }, SITE, now);
    expect(p.code.startsWith("KPPAIR1.")).toBe(true);
    const d = decodePairingCode(p.code)!;
    const fixture = JSON.parse(
      readFileSync(FIXTURES + "pairing-code.decoded.json", "utf8"),
    );
    expect(Object.keys(d).sort()).toEqual(Object.keys(fixture).sort());
    expect(d).toMatchObject({
      v: 1,
      kind: "khaopad.pairing",
      site_url: SITE.siteUrl,
      connector_id: p.connectorId,
      scopes: TONBAB_SCOPES,
      expires_at: "2026-12-25T03:30:00.000Z",
    });
    expect(d.api_key).toMatch(/^kp_live_/);
    expect(d.webhook_secret).toMatch(/^whsec_/);
    expect(d.inbound_secret).toMatch(/^insec_/);

    const connector = (await getActiveConnectorByKind(d1, "tonbab"))!;
    expect(connector.status).toBe("pending");
    const key = sqlite
      .prepare(`SELECT expires_at, scopes FROM api_keys WHERE id = ?`)
      .get(connector.apiKeyId) as {
      expires_at: string;
      scopes: string;
    };
    expect(key.expires_at).toBe("2026-12-25T03:30:00.000Z");
    expect(JSON.parse(key.scopes)).toEqual(TONBAB_SCOPES);
    const wh = (await content.getWebhook(connector.webhookId!))!;
    expect(wh).toMatchObject({
      enabled: false,
      format: "event_v1",
      connectorId: connector.id,
      secret: d.webhook_secret,
    });
    expect(await getSecret(env, "TONBAB_INBOUND_SECRET")).toBe(
      d.inbound_secret,
    );
    // The code itself is never stored.
    expect(
      JSON.stringify(sqlite.prepare(`SELECT * FROM connectors`).all()),
    ).not.toContain(d.api_key as string);
  });

  it("an unused code expires with 401 pairing_expired", async () => {
    const p = await createTonbabPairing({ env, content }, SITE);
    const d = decodePairingCode(p.code)!;
    sqlite
      .prepare(`UPDATE api_keys SET expires_at = '2020-01-01T00:00:00.000Z'`)
      .run();
    const res = await call(activateRoute, {
      key: d.api_key as string,
      method: "POST",
      path: `/x`,
      params: { id: p.connectorId },
      body: { webhook_url: "https://hooks.tonbab.example/k" },
    });
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe("pairing_expired");
  });

  it("regenerating revokes the previous key and subscription", async () => {
    const first = await createTonbabPairing({ env, content }, SITE);
    const firstKey = decodePairingCode(first.code)!.api_key as string;
    const firstWebhook = (await getActiveConnectorByKind(d1, "tonbab"))!
      .webhookId!;
    const second = await createTonbabPairing({ env, content }, SITE);
    expect(second.connectorId).not.toBe(first.connectorId);
    const res = await call(listOrdersRoute, {
      key: firstKey,
      path: "/api/v1/admin/orders",
    });
    expect(res.body.error.code).toBe("key_revoked");
    expect(await content.getWebhook(firstWebhook)).toBeNull();
  });

  it("refuses a new code while connected", async () => {
    await pairAndActivate();
    await expect(createTonbabPairing({ env, content }, SITE)).rejects.toThrow(
      /already connected/,
    );
  });
});

describe("handshake", () => {
  it("activate validates, clears expiry, enables the subscription and pings, signed v2", async () => {
    const { pairing, decoded, res } = await pairAndActivate();
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      connector_id: pairing.connectorId,
      status: "active",
      api_version: "2026-12-25",
      scopes: TONBAB_SCOPES,
    });
    expect(res.body.events).toContain("order.paid");
    const c = (await getActiveConnectorByKind(d1, "tonbab"))!;
    expect(c.status).toBe("active");
    expect(c.config).toMatchObject({ tonbab: { company_name: "Codustry" } });
    expect(
      (
        sqlite
          .prepare(`SELECT expires_at FROM api_keys WHERE id = ?`)
          .get(c.apiKeyId) as { expires_at: null }
      ).expires_at,
    ).toBeNull();

    const ping = calls.find(
      (x) => x.url === "https://hooks.tonbab.example/khaopad/tok_1",
    );
    expect(ping).toBeTruthy();
    const body = JSON.parse(ping!.body);
    expect(body).toMatchObject({
      type: "ping",
      api_version: "2026-12-25",
      data: { connector_id: c.id },
    });
    expect(body.id).toBe(ping!.headers["X-Khaopad-Event-Id"]);
    const v = await verifySignatureV2(
      decoded.webhook_secret as string,
      ping!.body,
      ping!.headers["Khaopad-Signature"],
    );
    expect(v.ok).toBe(true);
  });

  it("rejects an unsafe webhook URL and a key that doesn't own the connector", async () => {
    const p = await createTonbabPairing({ env, content }, SITE);
    const key = decodePairingCode(p.code)!.api_key as string;
    for (const webhook_url of [
      "http://hooks.example/x",
      "https://127.0.0.1/x",
      "https://localhost/x",
      "",
    ]) {
      const res = await call(activateRoute, {
        key,
        method: "POST",
        path: "/x",
        params: { id: p.connectorId },
        body: { webhook_url },
      });
      expect(res.status, webhook_url).toBe(400);
    }
    const other = await content.createApiKey({
      label: "other",
      scopes: ["orders:read"],
    });
    const res = await call(activateRoute, {
      key: other.rawKey,
      method: "POST",
      path: "/x",
      params: { id: p.connectorId },
      body: { webhook_url: "https://hooks.tonbab.example/k" },
    });
    expect(res.status).toBe(404);
  });

  it("deactivate shows paused; activate again resumes; health reports state", async () => {
    const { pairing, decoded } = await pairAndActivate();
    const key = decoded.api_key as string;
    const params = { id: pairing.connectorId };
    const off = await call(deactivateRoute, {
      key,
      method: "POST",
      path: "/x",
      params,
    });
    expect(off.body).toEqual({
      connector_id: pairing.connectorId,
      status: "paused",
    });
    const health = await call(healthRoute, { key, path: "/x", params });
    expect(health.body).toMatchObject({
      status: "paused",
      api_version: "2026-12-25",
      errors_24h: 0,
    });
    expect(Object.keys(health.body).sort()).toEqual(
      [
        "api_version",
        "capabilities",
        "errors_24h",
        "last_inbound_at",
        "last_outbound_at",
        "product_sync",
        "status",
      ].sort(),
    );
    // Promotions v2: a new pairing carries the discount scopes.
    expect(health.body.capabilities).toEqual(["discounts.v2"]);
    expect(health.body.product_sync).toEqual({
      enabled: false,
      push_path: "/api/connectors/tonbab/products",
      priceOwner: "tonbab",
      syncTitleDescription: false,
      hideWhenArchivedInTonbab: true,
      autoCreateDrafts: true,
    });
    expect(health.body.last_outbound_at).not.toBeNull(); // the ping succeeded
    const on = await call(activateRoute, {
      key,
      method: "POST",
      path: "/x",
      params,
      body: { webhook_url: "https://hooks.tonbab.example/khaopad/tok_1" },
    });
    expect(on.body.status).toBe("active");
  });

  it("an admin's pause holds: the key can't resume it, move the webhook or read orders", async () => {
    const { pairing, decoded } = await pairAndActivate();
    const key = decoded.api_key as string;
    const params = { id: pairing.connectorId };
    await setPaused(
      d1,
      (await getConnector(d1, pairing.connectorId))!,
      true,
      "admin1",
    );
    const orders = await call(listOrdersRoute, {
      key,
      path: "/api/v1/admin/orders",
    });
    expect(orders.status).toBe(409);
    expect(orders.body.error.code).toBe("conflict");
    const on = await call(activateRoute, {
      key,
      method: "POST",
      path: "/x",
      params,
      body: { webhook_url: "https://elsewhere.example/hook" },
    });
    expect(on.status).toBe(409);
    const c = (await getConnector(d1, pairing.connectorId))!;
    expect(c.status).toBe("paused");
    expect(c.config.webhook_url).toBe(
      "https://hooks.tonbab.example/khaopad/tok_1",
    );
    expect((await content.getWebhook(c.webhookId!))!.url).toBe(
      "https://hooks.tonbab.example/khaopad/tok_1",
    );
    // Health still answers, so Tonbab can show why.
    const health = await call(healthRoute, { key, path: "/x", params });
    expect(health.body.status).toBe("paused");
    // Once an admin resumes, the key works again.
    await setPaused(d1, c, false, "admin1");
    const after = await call(listOrdersRoute, {
      key,
      path: "/api/v1/admin/orders",
    });
    expect(after.status).toBe(200);
  });

  it("a webhook_url move on re-activate is its own audit entry", async () => {
    const { pairing, decoded } = await pairAndActivate();
    await call(activateRoute, {
      key: decoded.api_key as string,
      method: "POST",
      path: "/x",
      params: { id: pairing.connectorId },
      body: { webhook_url: "https://hooks2.tonbab.example/k" },
    });
    const row = sqlite
      .prepare(
        `SELECT metadata FROM audit_log WHERE action = 'connector.update' AND entity_id = ?`,
      )
      .get(pairing.connectorId) as { metadata: string } | undefined;
    expect(row).toBeTruthy();
    expect(JSON.parse(row!.metadata)).toMatchObject({
      change: "webhook_url",
      from: "https://hooks.tonbab.example",
      to: "https://hooks2.tonbab.example",
    });
  });

  it("activate with promotions_api stores the token sealed and adds discounts.central_reserve", async () => {
    const { pairing, decoded } = await pairAndActivate();
    const key = decoded.api_key as string;
    const params = { id: pairing.connectorId };
    const bad = await call(activateRoute, {
      key,
      method: "POST",
      path: "/x",
      params,
      body: {
        webhook_url: "https://hooks.tonbab.example/khaopad/tok_1",
        tonbab: {
          promotions_api: { base_url: "http://tonbab.example", token: "short" },
        },
      },
    });
    expect(bad.status).toBe(400);
    const token = "tbp_live_0123456789abcdefABCDEF";
    const on = await call(activateRoute, {
      key,
      method: "POST",
      path: "/x",
      params,
      body: {
        webhook_url: "https://hooks.tonbab.example/khaopad/tok_1",
        tonbab: {
          channel_store_id: "cs_1",
          promotions_api: { base_url: "https://api.tonbab.example/", token },
        },
      },
    });
    expect(on.status).toBe(200);
    expect(JSON.stringify(on.body)).not.toContain(token);
    const row = sqlite
      .prepare(`SELECT config, secret_refs FROM connectors WHERE id = ?`)
      .get(pairing.connectorId) as { config: string; secret_refs: string };
    expect(JSON.parse(row.config).promotions_api).toEqual({
      base_url: "https://api.tonbab.example",
    });
    expect(row.config).not.toContain(token);
    expect(JSON.parse(row.secret_refs)).toContain("TONBAB_PROMOTIONS_TOKEN");
    // Stored encrypted, readable by the client.
    expect(await getSecret(env, "TONBAB_PROMOTIONS_TOKEN")).toBe(token);
    const stored = sqlite
      .prepare(
        `SELECT * FROM managed_secrets WHERE key = 'TONBAB_PROMOTIONS_TOKEN'`,
      )
      .get();
    expect(JSON.stringify(stored)).not.toContain(token);
    const health = await call(healthRoute, { key, path: "/x", params });
    expect(health.body.capabilities).toEqual([
      "discounts.v2",
      "discounts.central_reserve",
    ]);
  });

  it("a pairing made before discounts gets them from Grant discount access (same key, audited, scopes_changed sent)", async () => {
    const { pairing, decoded } = await pairAndActivate();
    const key = decoded.api_key as string;
    const params = { id: pairing.connectorId };
    // Simulate an older pairing: no discount scopes, no discount events.
    const connector = sqlite
      .prepare(`SELECT api_key_id, webhook_id FROM connectors WHERE id = ?`)
      .get(pairing.connectorId) as { api_key_id: string; webhook_id: string };
    sqlite
      .prepare(`UPDATE api_keys SET scopes = ? WHERE id = ?`)
      .run(
        JSON.stringify(
          TONBAB_SCOPES.filter((s) => !s.startsWith("discounts:")),
        ),
        connector.api_key_id,
      );
    const wh = await content.getWebhook(connector.webhook_id);
    await content.updateWebhook(connector.webhook_id, {
      events: wh!.events.filter((e) => !e.startsWith("discount.")),
    });
    const before = await call(healthRoute, { key, path: "/x", params });
    expect(before.body.capabilities).toEqual([]);

    calls = [];
    const r = await grantTonbabDiscountAccess(
      { env, content },
      pairing.connectorId,
      "admin1",
    );
    await settle();
    expect(r.changed).toBe(true);
    expect(r.scopes).toEqual(
      expect.arrayContaining(["discounts:read", "discounts:write"]),
    );
    const after = await call(healthRoute, { key, path: "/x", params });
    expect(after.body.capabilities).toEqual(["discounts.v2"]);
    expect((await content.getWebhook(connector.webhook_id))!.events).toEqual(
      expect.arrayContaining(TONBAB_DISCOUNT_EVENTS),
    );
    const sent = calls.map((c) => JSON.parse(c.body));
    expect(
      sent.find((b) => b.type === "connector.scopes_changed")?.data,
    ).toMatchObject({
      connector_id: pairing.connectorId,
    });
    expect(
      sqlite
        .prepare(
          `SELECT COUNT(*) AS n FROM audit_log WHERE action = 'connector.scopes_change'`,
        )
        .get(),
    ).toEqual({ n: 1 });
    // Idempotent: a second grant changes nothing.
    const again = await grantTonbabDiscountAccess(
      { env, content },
      pairing.connectorId,
      "admin1",
    );
    expect(again.changed).toBe(false);
  });

  it("disconnect revokes the key, drops the subscription and wipes the inbound secret", async () => {
    const { decoded } = await pairAndActivate();
    const c = (await getActiveConnectorByKind(d1, "tonbab"))!;
    await disconnectConnector({ env, content }, c, "admin1");
    const res = await call(listOrdersRoute, {
      key: decoded.api_key as string,
      path: "/api/v1/admin/orders",
    });
    expect(res.body.error.code).toBe("key_revoked");
    expect(await content.getWebhook(c.webhookId!)).toBeNull();
    expect(await getSecret(env, "TONBAB_INBOUND_SECRET")).toBeNull();
    const actions = (
      sqlite
        .prepare(`SELECT action FROM audit_log WHERE action LIKE 'connector.%'`)
        .all() as {
        action: string;
      }[]
    ).map((r) => r.action);
    expect(actions).toEqual(
      expect.arrayContaining([
        "connector.connect",
        "connector.activate",
        "connector.secret_change",
        "connector.disconnect",
      ]),
    );
  });
});

describe("stock owner and no echo", () => {
  it("while paired, only Tonbab's key may set stock; its changes are not echoed back", async () => {
    seedVariant("v1", "SKU-1", 5);
    const legacy = await content.createWebhook({
      label: "other receiver",
      url: "https://other.example/hook",
      events: ["inventory.adjusted"],
    });
    const { decoded } = await pairAndActivate();
    expect(await stockOwner(d1)).toMatchObject({ name: "Tonbab" });

    const other = await content.createApiKey({
      label: "other",
      scopes: ["inventory:write"],
    });
    const blocked = await call(putInventoryRoute, {
      key: other.rawKey,
      method: "PUT",
      path: "/x",
      params: { sku: "SKU-1" },
      body: { on_hand: 1 },
      idem: "a",
    });
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.details.stock_owner).toBe("tonbab");

    calls = [];
    const ok = await call(putInventoryRoute, {
      key: decoded.api_key as string,
      method: "PUT",
      path: "/x",
      params: { sku: "SKU-1" },
      body: { on_hand: 9, observed_at: "2026-12-25T06:00:00Z" },
      idem: "b",
    });
    expect(ok.status).toBe(200);
    // Run the dispatch the route started in the background.
    await settle();
    const toOther = calls.filter((c) => c.url === legacy.url);
    const toTonbab = calls.filter((c) =>
      c.url.startsWith("https://hooks.tonbab.example"),
    );
    expect(toTonbab).toHaveLength(0);
    expect(toOther).toHaveLength(1);
    const c = (await getActiveConnectorByKind(d1, "tonbab"))!;
    expect(JSON.parse(toOther[0].body).data.origin_connector).toBe(c.id);
  });

  it("switching inventory.sync off hands stock back to Khao Pad", async () => {
    await pairAndActivate();
    const c = (await getActiveConnectorByKind(d1, "tonbab"))!;
    await setCapabilities(d1, c, ["orders.export"], "admin1");
    expect(await stockOwner(d1)).toBeNull();
  });
});

describe("event_v1 body", () => {
  it("matches the contract fixture shape for order.paid", async () => {
    const { decoded } = await pairAndActivate();
    calls = [];
    await dispatchEvent(content, {
      event: "order.paid",
      payload: {
        orderId: "ord_1",
        orderNumber: "KHP-2026-00001",
        channel: "online_store",
        financialStatus: "paid",
        fulfillmentStatus: "unfulfilled",
        totalSatang: 100,
      },
    });
    const sent = calls.find((x) =>
      x.url.startsWith("https://hooks.tonbab.example"),
    )!;
    const body = JSON.parse(sent.body);
    const fixture = JSON.parse(
      readFileSync(FIXTURES + "webhook.order.paid.body.json", "utf8"),
    );
    expect(Object.keys(body).sort()).toEqual(Object.keys(fixture).sort());
    expect(Object.keys(body.data).sort()).toEqual(
      Object.keys(fixture.data).sort(),
    );
    expect(body.data).toMatchObject({
      order_id: "ord_1",
      financial_status: "paid",
      origin_connector: null,
    });
    expect(body.data.totalSatang).toBeUndefined();
    expect(body.id).toMatch(/^evt_/);
    const v = await verifySignatureV2(
      decoded.webhook_secret as string,
      sent.body,
      sent.headers["Khaopad-Signature"],
    );
    expect(v.ok).toBe(true);
  });
});

describe("POS push with the paired inbound secret", () => {
  it("accepts a v2 push signed with inbound_secret and stamps last_inbound_at", async () => {
    const { decoded } = await pairAndActivate();
    const body = readFileSync(
      FIXTURES + "inbound.pos-push.body.json",
      "utf8",
    ).replace(/\n$/, "");
    const request = new Request("https://shop.example.com/api/sync/tonbab", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "tonbab-signature": await signatureHeaderV2(
          decoded.inbound_secret as string,
          body,
        ),
      },
      body,
    });
    const res = await posPushRoute({
      request,
      platform: { env },
      locals: { content },
    } as never);
    expect(res.status).toBe(200);
    const c = (await getActiveConnectorByKind(d1, "tonbab"))!;
    expect(c.lastInboundAt).not.toBeNull();
    // A push signed with anything else is refused.
    const bad = await posPushRoute({
      request: new Request("https://shop.example.com/api/sync/tonbab", {
        method: "POST",
        headers: {
          "tonbab-signature": await signatureHeaderV2("insec_wrong", body),
        },
        body,
      }),
      platform: { env },
      locals: { content },
    } as never);
    expect(bad.status).toBe(401);
  });
});
