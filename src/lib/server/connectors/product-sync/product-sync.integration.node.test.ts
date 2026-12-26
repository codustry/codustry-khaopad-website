/**
 * Product sync end to end against the real migrations: the signed push
 * endpoint, revision idempotency, SKU linking, draft creation through
 * the job queue, image copy with dedupe, field-level ownership (a Tonbab
 * write to a Khao Pad-owned field is ignored), lifecycle flags, and the
 * `source` block on GET /products.
 */
import { readFileSync } from "node:fs";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { D1ContentProvider } from "$lib/server/content/providers/d1";
import { d1Shim, migratedDatabase } from "$lib/server/testing/sqlite-d1";
import { signatureHeaderV2 } from "$lib/server/webhooks/signature";
import { ShopService } from "$plugins/shop/service";
import { getInventorySettings } from "$plugins/shop/variant-editing";
import { listProductMedia } from "$plugins/shop/product-media";
import {
  createTonbabPairing,
  decodePairingCode,
  drainSyncJobs,
  getActiveConnectorByKind,
  setCapabilities,
} from "../index";
import { POST as activateRoute } from "../../../../routes/api/v1/admin/connectors/[id]/activate/+server";
import { POST as pushRoute } from "../../../../routes/api/connectors/tonbab/products/+server";
import { GET as listProductsRoute } from "../../../../routes/api/v1/admin/products/+server";
import {
  importStagedProducts,
  listStagedProducts,
  productSyncInfo,
  saveProductSyncSettings,
  setTitleSyncOverride,
  stripLockedVariantFields,
  updateFromSource,
} from "./engine";

let sqlite: Database.Database;
let d1: D1Database;
let content: D1ContentProvider;
let env: App.Platform["env"];
let secret: string;
let apiKey: string;
let connectorId: string;
let r2Puts: string[];
let imageFetches: string[];

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- response JSON is checked by assertions
type Json = Record<string, any>;

const IMG = "https://cdn.tonbab.example/public/product-photos/t1/a.webp";

function variant(over: Record<string, unknown> = {}) {
  return {
    tonbab_variant_id: "tv1",
    sku: "EX-1",
    barcode: "885001",
    option_values: [],
    price_satang: 20000,
    cost_satang: 5000,
    weight_grams: 300,
    status: "active",
    ...over,
  };
}

function item(over: Record<string, unknown> = {}) {
  return {
    tonbab_product_id: "tp1",
    revision: 1,
    updated_at: "2026-12-25T04:00:00Z",
    sell_online: true,
    status: "active",
    name: { th: "น้ำหอม", en: "Perfume" },
    description: { th: "หอมมาก", en: "Smells nice" },
    brand: "Brand B",
    price_includes_vat: true,
    options: [],
    variants: [variant()],
    images: [{ id: "img1", url: IMG, sha256: null, alt: "front", position: 0 }],
    ...over,
  };
}

async function push(
  items: unknown[],
  opts: { sign?: "ok" | "bad" | "stale" | "none" | "legacy" } = {},
) {
  const body = JSON.stringify({ source: "tonbab", items });
  const headers = new Headers({ "content-type": "application/json" });
  const now = Math.floor(Date.now() / 1000);
  const mode = opts.sign ?? "ok";
  if (mode === "ok") {
    headers.set("Tonbab-Signature", await signatureHeaderV2(secret, body, now));
  } else if (mode === "bad") {
    headers.set("Tonbab-Signature", await signatureHeaderV2("nope", body, now));
  } else if (mode === "stale") {
    headers.set(
      "Tonbab-Signature",
      await signatureHeaderV2(secret, body, now - 3600),
    );
  } else if (mode === "legacy") {
    headers.set("X-Tonbab-Signature", "c2lnbmF0dXJl");
  }
  const url = new URL(
    "https://shop.example.com/api/connectors/tonbab/products",
  );
  const res = await pushRoute({
    request: new Request(url, { method: "POST", headers, body }),
    url,
    params: {},
    platform: { env },
    locals: { content },
  } as never);
  return { status: res.status, body: (await res.json()) as Json };
}

async function drain() {
  // The push route already kicked a drain in the background; let it finish.
  for (let i = 0; i < 200; i++) {
    const busy = sqlite
      .prepare("SELECT count(*) AS n FROM sync_jobs WHERE status = 'running'")
      .get() as { n: number };
    if (busy.n === 0) break;
    await new Promise((r) => setTimeout(r, 10));
  }
  await drainSyncJobs({ env, content }, { limit: 20 });
  const failed = sqlite
    .prepare(
      "SELECT kind, last_error FROM sync_jobs WHERE last_error IS NOT NULL",
    )
    .all();
  if (failed.length) throw new Error(JSON.stringify(failed));
}

async function enableSync() {
  const c = (await getActiveConnectorByKind(d1, "tonbab"))!;
  await setCapabilities(d1, c, [...c.capabilities, "products.sync"], null);
}

async function seedProduct(sku: string, extra: { compareAt?: number } = {}) {
  const svc = new ShopService(d1);
  const id = await svc.createProduct({
    status: "active",
    vendor: "Brand A",
    seoTitle: "Hand-written SEO",
    localizations: {
      en: { title: `Web title ${sku}`, descriptionMarkdown: "Web copy" },
    },
    variants: [
      {
        sku,
        priceSatang: 19000,
        compareAtSatang: extra.compareAt ?? 25000,
        optionValueIds: [],
      },
    ],
  });
  return id;
}

const row = (sql: string, ...args: unknown[]) =>
  sqlite.prepare(sql).get(...args) as Json;

beforeEach(async () => {
  sqlite = migratedDatabase();
  d1 = d1Shim(sqlite);
  content = new D1ContentProvider(d1);
  r2Puts = [];
  imageFetches = [];
  env = {
    DB: d1,
    BETTER_AUTH_SECRET: "test-master-secret-0123456789abcdef",
    PUBLIC_SITE_URL: "https://shop.example.com",
    MEDIA_BUCKET: {
      put: async (key: string) => {
        r2Puts.push(key);
        return {};
      },
    },
  } as unknown as App.Platform["env"];
  sqlite
    .prepare(
      `INSERT INTO users (id, name, email, email_verified, role, created_at, updated_at)
       VALUES ('admin1', 'Admin', 'admin@example.com', 1, 'super_admin', '2026-01-01', '2026-01-01')`,
    )
    .run();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (String(url).startsWith("https://cdn.tonbab.example/")) {
        imageFetches.push(String(url));
        return new Response(new Uint8Array([1, 2, 3, 4]), {
          status: 200,
          headers: { "content-type": "image/webp" },
        });
      }
      return new Response("ok", { status: 200 });
    }),
  );
  const pairing = await createTonbabPairing(
    { env, content },
    {
      siteUrl: "https://shop.example.com",
      siteName: "Shop",
      actorId: "admin1",
    },
  );
  const decoded = decodePairingCode(pairing.code)!;
  secret = decoded.inbound_secret as string;
  apiKey = decoded.api_key as string;
  connectorId = pairing.connectorId;
  const url = new URL(`https://shop.example.com/x`);
  await activateRoute({
    request: new Request(url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${apiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ webhook_url: "https://hooks.tonbab.example/k" }),
    }),
    url,
    params: { id: connectorId },
    platform: { env },
    locals: { content },
  } as never);
});

afterEach(() => vi.unstubAllGlobals());

describe("transport", () => {
  it("refuses unsigned, badly signed, stale and legacy-signed pushes", async () => {
    await enableSync();
    expect((await push([item()], { sign: "none" })).body.code).toBe(
      "MISSING_SIGNATURE",
    );
    expect((await push([item()], { sign: "bad" })).status).toBe(401);
    expect((await push([item()], { sign: "stale" })).body.code).toBe(
      "STALE_SIGNATURE",
    );
    expect((await push([item()], { sign: "legacy" })).status).toBe(401);
  });

  it("is off (403) until product sync is turned on; pairing starts it off", async () => {
    const res = await push([item()]);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe("PRODUCT_SYNC_DISABLED");
  });

  it("413 over 100 items, 400 malformed, per-item errors never fail the batch", async () => {
    await enableSync();
    const big = Array.from({ length: 101 }, (_, i) =>
      item({ tonbab_product_id: `p${i}` }),
    );
    expect((await push(big)).status).toBe(413);
    const res = await push([{ nonsense: true }, item({ sell_online: false })]);
    expect(res.status).toBe(200);
    expect(res.body.results.map((r: Json) => r.result)).toEqual([
      "error",
      "staged",
    ]);
    expect(res.body.results[0].code).toBe("INVALID_ITEM");
  });

  it("adds product.created/deleted to the Tonbab subscription", async () => {
    await enableSync();
    await push([item({ sell_online: false })]);
    const c = (await getActiveConnectorByKind(d1, "tonbab"))!;
    const hook = await content.getWebhook(c.webhookId!);
    expect(hook!.events).toEqual(
      expect.arrayContaining([
        "product.created",
        "product.updated",
        "product.deleted",
      ]),
    );
  });
});

describe("new products: draft creation", () => {
  it("'sell online' creates a draft (never published) with Tonbab's data and images", async () => {
    await enableSync();
    const res = await push([item()]);
    expect(res.body.results[0]).toMatchObject({ result: "queued" });
    await drain();
    const link = row(
      "SELECT * FROM connector_products WHERE external_id = 'tp1'",
    );
    expect(link.product_id).toBeTruthy();
    const p = (await new ShopService(d1).getProduct(link.product_id))!;
    expect(p.status).toBe("draft");
    expect(p.publishedAt).toBeNull();
    expect(p.vendor).toBe("Brand B");
    expect(p.localizations.en.title).toBe("Perfume");
    expect(p.localizations.th.title).toBe("น้ำหอม");
    expect(p.variants[0]).toMatchObject({
      sku: "EX-1",
      barcode: "885001",
      priceSatang: 20000,
      weightGrams: 300,
    });
    const inv = await getInventorySettings(d1, [p.variants[0].id]);
    expect(inv.get(p.variants[0].id)?.costSatang).toBe(5000);
    const gallery = await listProductMedia(d1, p.id);
    expect(gallery).toHaveLength(1);
    expect(gallery[0].alt).toBe("front");
    expect(r2Puts).toHaveLength(1);
  });

  it("copies each image once: same id or same content is reused", async () => {
    await enableSync();
    await push([
      item(),
      item({
        tonbab_product_id: "tp2",
        variants: [variant({ tonbab_variant_id: "tv2", sku: "EX-2" })],
        images: [
          { id: "img1", url: IMG, position: 0 },
          { id: "img-copy", url: IMG + "?copy", position: 1 },
        ],
      }),
    ]);
    await drain();
    expect(r2Puts).toHaveLength(1);
    // img1 fetched once; img-copy fetched but deduped by hash.
    expect(imageFetches).toHaveLength(2);
    const count = row("SELECT count(*) AS n FROM connector_media").n;
    expect(count).toBe(2);
  });

  it("a Thai-only name still creates a product and flags the English title", async () => {
    await enableSync();
    await push([item({ name: { th: "ไทยเท่านั้น" } })]);
    await drain();
    const link = row("SELECT * FROM connector_products");
    const p = (await new ShopService(d1).getProduct(link.product_id))!;
    expect(p.slug).toBe("ex-1");
    expect(JSON.parse(link.warnings)).toContain("needs_english_title");
  });

  it("autoCreateDrafts off → staged; an admin imports it from the picker", async () => {
    await enableSync();
    await saveProductSyncSettings(d1, { autoCreateDrafts: false });
    expect((await push([item()])).body.results[0].result).toBe("staged");
    const staged = await listStagedProducts(d1, connectorId, { q: "perf" });
    expect(staged.map((s) => s.externalId)).toEqual(["tp1"]);
    await importStagedProducts(d1, connectorId, ["tp1"]);
    await drain();
    expect(await listStagedProducts(d1, connectorId)).toEqual([]);
  });
});

describe("existing products: link by SKU and ownership", () => {
  it("links by SKU without duplicating; applies only Tonbab-owned fields", async () => {
    await enableSync();
    const pid = await seedProduct("EX-1");
    const res = await push([
      item({
        seo: { title: "Tonbab SEO" },
        publish_status: "archived",
        collections: ["sale"],
        variants: [variant({ compare_at_satang: 1 })],
      }),
    ]);
    expect(res.body.results[0]).toMatchObject({
      result: "linked",
      product_id: pid,
    });
    expect(res.body.results[0].ignored_fields).toEqual([
      "collections",
      "publish_status",
      "seo",
      "variants[0].compare_at_satang",
    ]);
    expect(row("SELECT count(*) AS n FROM shop_products").n).toBe(1);
    const p = (await new ShopService(d1).getProduct(pid))!;
    // Tonbab-owned: applied.
    expect(p.vendor).toBe("Brand B");
    expect(p.variants[0]).toMatchObject({
      barcode: "885001",
      priceSatang: 20000,
      weightGrams: 300,
    });
    // Khao Pad-owned: untouched.
    expect(p.status).toBe("active");
    expect(p.seoTitle).toBe("Hand-written SEO");
    expect(p.variants[0].compareAtSatang).toBe(25000);
    expect(p.localizations.en).toMatchObject({
      title: "Web title EX-1",
      descriptionMarkdown: "Web copy",
    });
    expect(await listProductMedia(d1, pid)).toEqual([]);
  });

  it("priceOwner=khaopad: Tonbab's price is ignored", async () => {
    await enableSync();
    await saveProductSyncSettings(d1, { priceOwner: "khaopad" });
    const pid = await seedProduct("EX-1");
    await push([item()]);
    const p = (await new ShopService(d1).getProduct(pid))!;
    expect(p.variants[0].priceSatang).toBe(19000);
    expect(p.variants[0].barcode).toBe("885001");
  });

  it("title/description flow only with the per-product flag on", async () => {
    await enableSync();
    const pid = await seedProduct("EX-1");
    await push([item()]);
    await setTitleSyncOverride(d1, pid, true);
    await push([item({ revision: 2, name: { en: "Renamed", th: "ชื่อใหม่" } })]);
    const p = (await new ShopService(d1).getProduct(pid))!;
    expect(p.localizations.en.title).toBe("Renamed");
    expect(p.localizations.th.title).toBe("ชื่อใหม่");
    const info = await productSyncInfo(d1, pid);
    expect(info.lockedFields).toEqual(
      expect.arrayContaining(["price", "title", "description", "sku"]),
    );
  });

  it("revision idempotency: replay → unchanged, older → stale and not applied", async () => {
    await enableSync();
    const pid = await seedProduct("EX-1");
    await push([item({ revision: 5 })]);
    expect((await push([item({ revision: 5 })])).body.results[0].result).toBe(
      "unchanged",
    );
    const stale = await push([
      item({ revision: 4, variants: [variant({ price_satang: 1 })] }),
    ]);
    expect(stale.body.results[0]).toMatchObject({
      result: "skipped",
      reason: "stale_revision",
    });
    const p = (await new ShopService(d1).getProduct(pid))!;
    expect(p.variants[0].priceSatang).toBe(20000);
  });

  it("SKUs spread over two Khao Pad products → SKU_CONFLICT for that item only", async () => {
    await enableSync();
    await seedProduct("A-1");
    await seedProduct("B-1");
    const res = await push([
      item({
        variants: [
          variant({ sku: "A-1" }),
          variant({ tonbab_variant_id: "tv2", sku: "B-1" }),
        ],
      }),
      item({
        tonbab_product_id: "tp-ok",
        sell_online: false,
        variants: [variant({ tonbab_variant_id: "x", sku: "Z" })],
      }),
    ]);
    expect(res.body.results[0]).toMatchObject({
      result: "error",
      code: "SKU_CONFLICT",
    });
    expect(res.body.results[1].result).toBe("staged");
  });

  it("several Tonbab SKUs may feed one Khao Pad product (one per variant)", async () => {
    await enableSync();
    const svc = new ShopService(d1);
    const pid = await svc.createProduct({
      status: "active",
      localizations: { en: { title: "Mist" } },
      options: [
        {
          name: "Size",
          position: 1,
          values: [
            { id: "v100", value: "100 ml" },
            { id: "v250", value: "250 ml" },
          ],
        },
      ],
      variants: [
        { sku: "M-100", priceSatang: 100, optionValueIds: ["v100"] },
        { sku: "M-250", priceSatang: 200, optionValueIds: ["v250"] },
      ],
    });
    const res = await push([
      item({
        tonbab_product_id: "a",
        variants: [
          variant({
            tonbab_variant_id: "a",
            sku: "M-100",
            price_satang: 59000,
          }),
        ],
      }),
      item({
        tonbab_product_id: "b",
        variants: [
          variant({
            tonbab_variant_id: "b",
            sku: "M-250",
            price_satang: 99000,
          }),
        ],
      }),
    ]);
    expect(res.body.results.map((r: Json) => r.result)).toEqual([
      "linked",
      "linked",
    ]);
    const p = (await svc.getProduct(pid))!;
    expect(p.variants.map((v) => v.priceSatang).sort()).toEqual([59000, 99000]);
    // Product-level text is not synced from several sources.
    const info = await productSyncInfo(d1, pid);
    expect(info.sources).toHaveLength(2);
    expect(info.titleSync).toBe(false);
  });

  it("a SKU renamed in Tonbab follows the linked variant", async () => {
    await enableSync();
    const pid = await seedProduct("EX-1");
    await push([item()]);
    await push([
      item({ revision: 2, variants: [variant({ sku: "EX-1-NEW" })] }),
    ]);
    const p = (await new ShopService(d1).getProduct(pid))!;
    expect(p.variants.map((v) => v.sku)).toEqual(["EX-1-NEW"]);
  });
});

describe("push response matches the contract fixtures", () => {
  const FIXTURES = new URL(
    "../../../../../contracts/connectors/fixtures/",
    import.meta.url,
  ).pathname;
  const fixture = (n: string) =>
    JSON.parse(readFileSync(FIXTURES + n, "utf8")) as Json;
  const keys = (o: Json) => Object.keys(o).sort();

  it("updated, hidden, queued and item-error results carry the documented fields", async () => {
    const fx = fixture("inbound.products-push.response.json").results as Json[];
    const [fxUpdated, fxQueued, fxHidden] = fx;
    const fxError = fixture("inbound.products-push.item-error.response.json");
    await enableSync();

    await seedProduct("EX-1");
    await push([item()]);
    const updated = (await push([item({ revision: 2 })])).body.results[0];
    expect(updated.result).toBe("updated");
    expect(keys(updated)).toEqual(keys(fxUpdated));

    const hidden = (await push([item({ revision: 3, status: "archived" })]))
      .body.results[0];
    expect(hidden).toMatchObject({
      result: "updated",
      reason: "hidden_on_web",
    });
    expect(keys(hidden)).toEqual(keys(fxHidden));
    expect(hidden.warnings).toEqual(fxHidden.warnings);

    const queued = (
      await push([
        item({
          tonbab_product_id: "tp-new",
          variants: [variant({ tonbab_variant_id: "tvn", sku: "NEW-1" })],
        }),
      ])
    ).body.results[0];
    expect(queued.result).toBe("queued");
    expect(keys(queued)).toEqual(keys(fxQueued));

    await seedProduct("A-1");
    await seedProduct("B-1");
    const conflict = (
      await push([
        item({
          tonbab_product_id: "tp-conflict",
          variants: [
            variant({ tonbab_variant_id: "ta", sku: "A-1" }),
            variant({ tonbab_variant_id: "tb", sku: "B-1" }),
          ],
        }),
      ])
    ).body.results[0];
    expect(conflict.code).toBe("SKU_CONFLICT");
    expect(keys(conflict)).toEqual(keys(fxError));
    await drain();
  });
});

describe("lifecycle", () => {
  it("archived in Tonbab → draft + flag; active again → flag cleared, still draft", async () => {
    await enableSync();
    const pid = await seedProduct("EX-1");
    await push([item()]);
    const hidden = await push([item({ revision: 2, status: "archived" })]);
    expect(hidden.body.results[0].reason).toBe("hidden_on_web");
    let p = (await new ShopService(d1).getProduct(pid))!;
    expect(p.status).toBe("draft");
    expect(
      (await productSyncInfo(d1, pid)).sources[0].hiddenBySourceAt,
    ).toBeTruthy();
    await push([item({ revision: 3 })]);
    p = (await new ShopService(d1).getProduct(pid))!;
    expect(p.status).toBe("draft");
    expect(
      (await productSyncInfo(d1, pid)).sources[0].hiddenBySourceAt,
    ).toBeNull();
  });

  it("hideWhenArchivedInTonbab off → stays published", async () => {
    await enableSync();
    await saveProductSyncSettings(d1, { hideWhenArchivedInTonbab: false });
    const pid = await seedProduct("EX-1");
    await push([item({ status: "archived" })]);
    expect((await new ShopService(d1).getProduct(pid))!.status).toBe("active");
  });

  it("deleted in Tonbab → flagged, never deleted", async () => {
    await enableSync();
    const pid = await seedProduct("EX-1");
    await push([item()]);
    await push([item({ revision: 2, status: "deleted", variants: [] })]);
    expect(await new ShopService(d1).getProduct(pid)).not.toBeNull();
    expect(
      row("SELECT source_deleted_at FROM connector_products").source_deleted_at,
    ).toBeTruthy();
  });

  it("deleted in Khao Pad → never recreated by a push", async () => {
    await enableSync();
    const pid = await seedProduct("EX-1");
    await push([item()]);
    await new ShopService(d1).deleteProduct(pid);
    const res = await push([item({ revision: 2 })]);
    expect(res.body.results[0]).toMatchObject({
      result: "skipped",
      reason: "deleted_in_khaopad",
    });
    await drain();
    expect(row("SELECT count(*) AS n FROM shop_products").n).toBe(0);
  });

  it("a variant Tonbab drops is flagged, not deleted; a new one is added", async () => {
    await enableSync();
    await push([
      item({
        options: [{ name: "Size", values: ["S", "M"] }],
        variants: [
          variant({ option_values: ["S"] }),
          variant({
            tonbab_variant_id: "tv2",
            sku: "EX-2",
            option_values: ["M"],
          }),
        ],
      }),
    ]);
    await drain();
    const pid = row("SELECT product_id FROM connector_products").product_id;
    await push([
      item({
        revision: 2,
        options: [{ name: "Size", values: ["S", "L"] }],
        variants: [
          variant({ option_values: ["S"] }),
          variant({
            tonbab_variant_id: "tv3",
            sku: "EX-3",
            option_values: ["L"],
          }),
        ],
      }),
    ]);
    const p = (await new ShopService(d1).getProduct(pid))!;
    expect(p.variants.map((v) => v.sku).sort()).toEqual([
      "EX-1",
      "EX-2",
      "EX-3",
    ]);
    expect(
      row(
        "SELECT missing_at FROM connector_variant_links WHERE external_variant_id = 'tv2'",
      ).missing_at,
    ).toBeTruthy();
  });
});

describe("Khao Pad side", () => {
  it("GET /products shows the source link and Tonbab variant ids", async () => {
    await enableSync();
    const pid = await seedProduct("EX-1");
    await push([item()]);
    const url = new URL("https://shop.example.com/api/v1/admin/products");
    const res = await listProductsRoute({
      request: new Request(url, {
        headers: { authorization: `Bearer ${apiKey}` },
      }),
      url,
      params: {},
      platform: { env },
      locals: { content },
    } as never);
    const body = (await res.json()) as Json;
    const p = body.data.find((x: Json) => x.id === pid);
    expect(p.source).toMatchObject({
      kind: "tonbab",
      tonbab_product_ids: ["tp1"],
      price_owner: "tonbab",
      sync_title_description: false,
      hidden_by_source: false,
    });
    expect(p.variants[0].tonbab_variant_id).toBe("tv1");
  });

  it("the editor guard drops locked fields", () => {
    const r = stripLockedVariantFields(
      { sku: "x", priceSatang: 1, compareAtSatang: 2, weightGrams: 3 },
      ["sku", "price", "weight"],
    );
    expect(r.fields).toEqual({ compareAtSatang: 2 });
    expect(r.dropped).toEqual(["sku", "priceSatang", "weightGrams"]);
  });

  it("'Update from Tonbab' re-applies and can pull content once", async () => {
    await enableSync();
    const pid = await seedProduct("EX-1");
    await push([item()]);
    const c = (await getActiveConnectorByKind(d1, "tonbab"))!;
    await updateFromSource({ env, content }, c, pid, {
      content: true,
      images: true,
    });
    await drain();
    const p = (await new ShopService(d1).getProduct(pid))!;
    expect(p.localizations.en.title).toBe("Perfume");
    expect(await listProductMedia(d1, pid)).toHaveLength(1);
  });
});
