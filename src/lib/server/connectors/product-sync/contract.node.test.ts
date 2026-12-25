/**
 * Product sync contract: the shared fixtures parse and validate, the
 * signature test vector verifies, and the validators reject bad items
 * one at a time without failing the batch.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  MAX_PRODUCTS_PER_PUSH,
  parseProductSyncEnvelope,
  validateProductSyncItem,
  type ProductSyncResult,
} from "./contract";
import { verifySignatureV2 } from "../../webhooks/signature";
import { verifyTonbabRequest } from "../../sync/tonbab";

const FIXTURES = new URL(
  "../../../../../contracts/connectors/fixtures/",
  import.meta.url,
).pathname;
const raw = (n: string) => readFileSync(FIXTURES + n, "utf8");

const body = raw("inbound.products-push.body.json");
const headers = JSON.parse(raw("inbound.products-push.headers.json"));

function baseItem(over: Record<string, unknown> = {}) {
  return {
    tonbab_product_id: "p1",
    revision: 1,
    updated_at: "2026-12-25T04:00:00Z",
    sell_online: true,
    status: "active",
    name: { th: "ชื่อ", en: "Name" },
    description: { th: null, en: null },
    brand: null,
    options: [],
    variants: [
      {
        tonbab_variant_id: "v1",
        sku: "SKU-1",
        barcode: null,
        option_values: [],
        price_satang: 1000,
        cost_satang: null,
        weight_grams: null,
      },
    ],
    images: [],
    ...over,
  };
}

describe("fixtures", () => {
  it("the push body parses and every item validates", () => {
    const env = parseProductSyncEnvelope(body);
    expect(env.ok).toBe(true);
    if (!env.ok) return;
    expect(env.body.items).toHaveLength(3);
    for (const it of env.body.items) {
      const r = validateProductSyncItem(it);
      expect(r.ok, JSON.stringify(r)).toBe(true);
    }
  });

  it("the signature vector verifies with the POS-push verifier", async () => {
    const sig = headers["Tonbab-Signature"];
    const r = await verifySignatureV2(headers._test.secret, body, sig, {
      now: headers._test.t,
    });
    expect(r.ok).toBe(true);
    const h = new Headers({ "Tonbab-Signature": sig });
    const v = await verifyTonbabRequest(
      { inbound: headers._test.secret },
      body,
      h,
      { now: headers._test.t },
    );
    expect(v).toEqual({ ok: true, scheme: "v2" });
    const tampered = await verifySignatureV2(
      headers._test.secret,
      body.replace("289000", "1"),
      sig,
      { now: headers._test.t },
    );
    expect(tampered).toEqual({ ok: false, code: "INVALID_SIGNATURE" });
  });

  it("response fixtures use only the documented result kinds", () => {
    const kinds = [
      "created",
      "queued",
      "linked",
      "updated",
      "staged",
      "unchanged",
      "skipped",
      "error",
    ];
    const res = JSON.parse(raw("inbound.products-push.response.json"));
    const err = JSON.parse(
      raw("inbound.products-push.item-error.response.json"),
    ) as ProductSyncResult;
    for (const r of [...res.results, err] as ProductSyncResult[]) {
      expect(kinds).toContain(r.result);
      expect(r).toHaveProperty("tonbab_product_id");
      expect(r).toHaveProperty("revision");
    }
  });
});

describe("envelope", () => {
  it("rejects non-JSON, wrong source and oversized batches", () => {
    expect(parseProductSyncEnvelope("{")).toMatchObject({
      code: "INVALID_JSON",
    });
    expect(
      parseProductSyncEnvelope(JSON.stringify({ source: "x", items: [] })),
    ).toMatchObject({ code: "MALFORMED_PAYLOAD" });
    const items = Array.from({ length: MAX_PRODUCTS_PER_PUSH + 1 }, () => ({}));
    expect(
      parseProductSyncEnvelope(JSON.stringify({ source: "tonbab", items })),
    ).toMatchObject({ code: "BATCH_TOO_LARGE" });
  });
});

describe("item validation", () => {
  it("accepts a minimal item and defaults VAT-inclusive pricing", () => {
    const r = validateProductSyncItem(baseItem());
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.item.price_includes_vat).toBe(true);
  });

  it.each([
    ["tonbab_product_id", { tonbab_product_id: "" }],
    ["revision", { revision: -1 }],
    ["revision", { revision: 1.5 }],
    ["updated_at", { updated_at: "yesterday" }],
    ["sell_online", { sell_online: "yes" }],
    ["status", { status: "published" }],
    ["name", { name: { th: "", en: " " } }],
    ["variants", { variants: [] }],
  ])("rejects a bad %s", (field, over) => {
    const r = validateProductSyncItem(baseItem(over));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.field).toBe(field);
  });

  it("requires a SKU per variant and refuses duplicates", () => {
    const v = baseItem().variants[0];
    const noSku = validateProductSyncItem(
      baseItem({ variants: [{ ...v, sku: " " }] }),
    );
    expect(noSku.ok).toBe(false);
    const dup = validateProductSyncItem(
      baseItem({ variants: [v, { ...v, tonbab_variant_id: "v2" }] }),
    );
    expect(dup.ok).toBe(false);
  });

  it("keeps SKUs exact and case-sensitive (trimmed only)", () => {
    const v = { ...baseItem().variants[0], sku: "  Ab-1 " };
    const r = validateProductSyncItem(baseItem({ variants: [v] }));
    expect(r.ok && r.item.variants[0].sku).toBe("Ab-1");
  });

  it("checks option values against the options", () => {
    const v = { ...baseItem().variants[0], option_values: ["XL"] };
    const r = validateProductSyncItem(
      baseItem({ options: [{ name: "Size", values: ["M"] }], variants: [v] }),
    );
    expect(r.ok).toBe(false);
  });

  it("rejects floats and negatives in money and weight", () => {
    const v = baseItem().variants[0];
    for (const bad of [
      { price_satang: 10.5 },
      { price_satang: -1 },
      { cost_satang: 1.1 },
      { weight_grams: -3 },
    ]) {
      const r = validateProductSyncItem(
        baseItem({ variants: [{ ...v, ...bad }] }),
      );
      expect(r.ok).toBe(false);
    }
  });

  it("allows a null price (Tonbab has none) and a variant-less tombstone", () => {
    const v = { ...baseItem().variants[0], price_satang: null };
    expect(validateProductSyncItem(baseItem({ variants: [v] })).ok).toBe(true);
    expect(
      validateProductSyncItem(
        baseItem({ status: "deleted", variants: [], name: {} }),
      ).ok,
    ).toBe(true);
  });

  it("only accepts https image urls", () => {
    const r = validateProductSyncItem(
      baseItem({ images: [{ id: "i", url: "http://x.example/a.jpg" }] }),
    );
    expect(r.ok).toBe(false);
  });

  it("lists Khao Pad-owned keys it was sent as ignored, never as data", () => {
    const v = { ...baseItem().variants[0], compare_at_satang: 500 };
    const r = validateProductSyncItem(
      baseItem({
        seo: { title: "x" },
        collections: ["c1"],
        publish_status: "active",
        variants: [v],
      }),
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.item.ignored_fields).toEqual([
      "collections",
      "publish_status",
      "seo",
      "variants[0].compare_at_satang",
    ]);
    expect(r.item).not.toHaveProperty("seo");
    expect(r.item.variants[0]).not.toHaveProperty("compare_at_satang");
  });
});
