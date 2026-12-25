/**
 * The product editor's save action on a Tonbab-synced product: fields
 * Tonbab owns keep their stored values whatever the form posts, Khao
 * Pad-owned fields save normally, and variant structure changes are
 * refused. Also: the activate handshake stores product_url_template.
 */
import Database from "better-sqlite3";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { D1ContentProvider } from "$lib/server/content/providers/d1";
import { d1Shim, migratedDatabase } from "$lib/server/testing/sqlite-d1";
import { ShopService } from "$plugins/shop/service";
import {
  activateConnector,
  createConnector,
  createTonbabPairing,
  disconnectConnector,
  getConnector,
  setCapabilities,
} from "../index";
import {
  productSyncInfo,
  saveProductSyncSettings,
  setTitleSyncOverride,
} from "./engine";
import { actions } from "../../../../routes/(admin)/admin/shop/products/[id]/+page.server";

let sqlite: Database.Database;
let d1: D1Database;
let content: D1ContentProvider;
let env: App.Platform["env"];

const user = { id: "admin1", role: "super_admin", email: "a@example.com" };

beforeEach(() => {
  sqlite = migratedDatabase();
  d1 = d1Shim(sqlite);
  content = new D1ContentProvider(d1);
  env = {
    DB: d1,
    BETTER_AUTH_SECRET: "test-master-secret-0123456789abcdef",
  } as unknown as App.Platform["env"];
  sqlite
    .prepare(
      `INSERT INTO users (id, name, email, email_verified, role, created_at, updated_at)
       VALUES ('admin1', 'Admin', 'a@example.com', 1, 'super_admin', '2026-01-01', '2026-01-01')`,
    )
    .run();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("ok")),
  );
});

async function linkedProduct() {
  const svc = new ShopService(d1);
  const pid = await svc.createProduct({
    status: "active",
    vendor: "Brand T",
    localizations: {
      en: { title: "Tonbab name", descriptionMarkdown: "Tonbab copy" },
    },
    variants: [
      {
        sku: "SKU-1",
        barcode: "885",
        priceSatang: 20000,
        compareAtSatang: null,
        weightGrams: 300,
        optionValueIds: [],
      },
    ],
  });
  const product = (await svc.getProduct(pid))!;
  const c = await createConnector(d1, {
    kind: "tonbab",
    actorId: null,
    status: "active",
  });
  const now = new Date().toISOString();
  sqlite
    .prepare(
      `INSERT INTO connector_products (connector_id, external_id, product_id, revision, snapshot,
         sell_online, received_at, synced_at, created_at, updated_at)
       VALUES (?, 'tp1', ?, 1, '{}', 1, ?, ?, ?, ?)`,
    )
    .run(c.id, pid, now, now, now, now);
  sqlite
    .prepare(
      `INSERT INTO connector_variant_links (connector_id, external_variant_id, external_product_id, variant_id, created_at)
       VALUES (?, 'tv1', 'tp1', ?, ?)`,
    )
    .run(c.id, product.variants[0].id, now);
  return { pid, variantId: product.variants[0].id, connectorId: c.id };
}

async function save(pid: string, fields: Record<string, string>) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return actions.save({
    request: new Request("https://shop.example.com/x", {
      method: "POST",
      body: fd,
    }),
    locals: { user, content },
    platform: { env },
    params: { id: pid },
  } as never);
}

describe("editor guard", () => {
  it("keeps Tonbab-owned fields, saves Khao Pad-owned ones", async () => {
    const { pid, variantId } = await linkedProduct();
    const p = `variant_${variantId}`;
    await save(pid, {
      title_en: "Web title",
      description_en: "Web copy",
      vendor: "Hacked vendor",
      [`${p}_price`]: "1.00",
      [`${p}_compare_at`]: "300.00",
      [`${p}_sku`]: "HACKED",
      [`${p}_barcode`]: "000",
      [`${p}_weight`]: "1",
      [`${p}_weight_unit`]: "g",
    });
    const after = (await new ShopService(d1).getProduct(pid))!;
    // Tonbab-owned (price owner tonbab by default): unchanged.
    expect(after.vendor).toBe("Brand T");
    expect(after.variants[0]).toMatchObject({
      sku: "SKU-1",
      barcode: "885",
      priceSatang: 20000,
      weightGrams: 300,
    });
    // Khao Pad-owned: saved.
    expect(after.variants[0].compareAtSatang).toBe(30000);
    expect(after.localizations.en.title).toBe("Web title");
  });

  it("priceOwner=khaopad unlocks the price", async () => {
    await saveProductSyncSettings(d1, { priceOwner: "khaopad" });
    const { pid, variantId } = await linkedProduct();
    const p = `variant_${variantId}`;
    await save(pid, {
      title_en: "Tonbab name",
      [`${p}_price`]: "150.00",
      [`${p}_sku`]: "SKU-1",
    });
    const after = (await new ShopService(d1).getProduct(pid))!;
    expect(after.variants[0].priceSatang).toBe(15000);
  });

  it("title/description stay as synced while the product's flag is on", async () => {
    const { pid, variantId } = await linkedProduct();
    await setTitleSyncOverride(d1, pid, true);
    await save(pid, {
      title_en: "Edited",
      description_en: "Edited copy",
      [`variant_${variantId}_price`]: "200.00",
    });
    const after = (await new ShopService(d1).getProduct(pid))!;
    expect(after.localizations.en).toMatchObject({
      title: "Tonbab name",
      descriptionMarkdown: "Tonbab copy",
    });
  });

  it("refuses adding options/variants on a synced product (409)", async () => {
    const { pid } = await linkedProduct();
    const fd = new FormData();
    fd.set("option_name", "Size");
    fd.set("option_value", "M");
    const res = (await actions.addOption({
      request: new Request("https://shop.example.com/x", {
        method: "POST",
        body: fd,
      }),
      locals: { user, content },
      platform: { env },
      params: { id: pid },
    } as never)) as { status?: number };
    expect(res.status).toBe(409);
  });
});

describe("lock follows the live sync", () => {
  it("unlocks every field once products.sync is turned off", async () => {
    const { pid, variantId, connectorId } = await linkedProduct();
    expect((await productSyncInfo(d1, pid)).lockedFields).toContain("price");
    const c = (await getConnector(d1, connectorId))!;
    await setCapabilities(
      d1,
      c,
      c.capabilities.filter((x) => x !== "products.sync"),
      "admin1",
    );
    const info = await productSyncInfo(d1, pid);
    expect(info.lockedFields).toEqual([]);
    expect(info.linked).toBe(true);
    // And the editor now saves the price and SKU it was sent.
    await save(pid, {
      title_en: "Tonbab name",
      [`variant_${variantId}_price`]: "150.00",
      [`variant_${variantId}_sku`]: "SKU-NEW",
    });
    const after = (await new ShopService(d1).getProduct(pid))!;
    expect(after.variants[0]).toMatchObject({
      priceSatang: 15000,
      sku: "SKU-NEW",
    });
  });

  it("unlocks every field once Tonbab is disconnected", async () => {
    const { pid, connectorId } = await linkedProduct();
    const c = (await getConnector(d1, connectorId))!;
    await disconnectConnector({ env, content }, c, "admin1");
    const info = await productSyncInfo(d1, pid);
    expect(info.lockedFields).toEqual([]);
    expect(info.linkedVariantIds).toEqual([]);
  });

  it("allows structure changes once sync is off", async () => {
    const { pid, connectorId } = await linkedProduct();
    const c = (await getConnector(d1, connectorId))!;
    await setCapabilities(d1, c, [], "admin1");
    const fd = new FormData();
    fd.set("option_name", "Size");
    fd.set("option_value", "M");
    const res = (await actions.addOption({
      request: new Request("https://shop.example.com/x", {
        method: "POST",
        body: fd,
      }),
      locals: { user, content },
      platform: { env },
      params: { id: pid },
    } as never)) as { status?: number } | undefined;
    expect(res?.status).not.toBe(409);
  });
});

describe("activate: product_url_template", () => {
  it("stores an https template with {id} and drops anything else", async () => {
    const pairing = await createTonbabPairing(
      { env, content },
      { siteUrl: "https://shop.example.com", siteName: "S", actorId: "admin1" },
    );
    const apiKeyId = (
      sqlite.prepare("SELECT api_key_id AS id FROM connectors").get() as {
        id: string;
      }
    ).id;
    await activateConnector(
      { env, content },
      pairing.connectorId,
      { id: apiKeyId },
      {
        webhook_url: "https://hooks.tonbab.example/k",
        tonbab: {
          product_url_template: "https://app.tonbab.example/products/{id}/edit",
        },
      },
    );
    let c = (await getConnector(d1, pairing.connectorId))!;
    expect(
      (c.config.tonbab as Record<string, unknown>).product_url_template,
    ).toBe("https://app.tonbab.example/products/{id}/edit");
    await activateConnector(
      { env, content },
      pairing.connectorId,
      { id: apiKeyId },
      {
        webhook_url: "https://hooks.tonbab.example/k",
        tonbab: { product_url_template: "javascript:alert(1)//{id}" },
      },
    );
    c = (await getConnector(d1, pairing.connectorId))!;
    expect(
      (c.config.tonbab as Record<string, unknown>).product_url_template,
    ).toBeNull();
  });
});
