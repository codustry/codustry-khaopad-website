/**
 * Product sync, Tonbab → Khao Pad: wire format and validation
 * (contracts/connectors/product-sync.md).
 *
 * Tonbab pushes full product snapshots (never deltas) to
 * `POST /api/connectors/tonbab/products`, signed like the POS push
 * (`Tonbab-Signature` v2 keyed with the pairing's inbound secret). Each
 * snapshot carries a per-product `revision` that only goes up, so a
 * replay or an out-of-order retry is detected and skipped.
 *
 * This module is pure: no database, no fetch. The envelope parser
 * rejects a body it cannot iterate (400/413, whole batch). Item problems
 * are per-item results and never fail the batch.
 */

export const PRODUCT_SYNC_API_VERSION = "2026-12-25";
export const MAX_PRODUCTS_PER_PUSH = 100;
export const MAX_VARIANTS_PER_PRODUCT = 100;
export const MAX_IMAGES_PER_PRODUCT = 20;
export const MAX_OPTIONS_PER_PRODUCT = 3;

const SKU_MAX = 120;
const TITLE_MAX = 300;
const DESCRIPTION_MAX = 50_000;
const ID_MAX = 200;
const URL_MAX = 2048;

export type LocalizedPair = { th?: string | null; en?: string | null };

export type ProductSyncVariant = {
  tonbab_variant_id: string;
  sku: string;
  barcode: string | null;
  /** One value per entry of the product's `options`, same order. */
  option_values: string[];
  /** Regular selling price. null = Tonbab has no price; the web price is left alone. */
  price_satang: number | null;
  cost_satang: number | null;
  weight_grams: number | null;
  status: "active" | "archived";
};

export type ProductSyncImage = {
  id: string;
  url: string;
  sha256: string | null;
  alt: string | null;
  position: number;
};

export type ProductSyncItem = {
  tonbab_product_id: string;
  revision: number;
  updated_at: string;
  /** Tonbab's "sell online" flag for this store's web channel. */
  sell_online: boolean;
  status: "active" | "archived" | "deleted";
  name: LocalizedPair;
  description: LocalizedPair;
  brand: string | null;
  /**
   * Whether `price_satang` includes VAT. When it differs from the
   * store's "prices include tax" setting the price is not applied.
   */
  price_includes_vat: boolean;
  category: { id: string; name: LocalizedPair } | null;
  options: Array<{ name: string; values: string[] }>;
  variants: ProductSyncVariant[];
  images: ProductSyncImage[];
  /**
   * Keys the sender included that Khao Pad owns (compare-at price, SEO,
   * publish status, collections, …). They are never applied; the result
   * lists them so the sender can stop sending them.
   */
  ignored_fields: string[];
};

export type ProductSyncEnvelope = {
  source: "tonbab";
  api_version: string;
  sent_at: string | null;
  /** Raw items: validate each with `validateProductSyncItem`. */
  items: unknown[];
};

export type EnvelopeError = {
  ok: false;
  code: "INVALID_JSON" | "MALFORMED_PAYLOAD" | "BATCH_TOO_LARGE";
  message: string;
};

export function parseProductSyncEnvelope(
  raw: string,
): { ok: true; body: ProductSyncEnvelope } | EnvelopeError {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, code: "INVALID_JSON", message: "Body is not JSON." };
  }
  if (!isObject(parsed)) {
    return {
      ok: false,
      code: "MALFORMED_PAYLOAD",
      message: "Body must be an object.",
    };
  }
  if (parsed.source !== "tonbab") {
    return {
      ok: false,
      code: "MALFORMED_PAYLOAD",
      message: 'source must be "tonbab".',
    };
  }
  if (!Array.isArray(parsed.items)) {
    return {
      ok: false,
      code: "MALFORMED_PAYLOAD",
      message: "items must be an array.",
    };
  }
  if (parsed.items.length > MAX_PRODUCTS_PER_PUSH) {
    return {
      ok: false,
      code: "BATCH_TOO_LARGE",
      message: `At most ${MAX_PRODUCTS_PER_PUSH} products per push.`,
    };
  }
  return {
    ok: true,
    body: {
      source: "tonbab",
      api_version:
        typeof parsed.api_version === "string"
          ? parsed.api_version
          : PRODUCT_SYNC_API_VERSION,
      sent_at: typeof parsed.sent_at === "string" ? parsed.sent_at : null,
      items: parsed.items,
    },
  };
}

/** Fields Khao Pad owns. A snapshot that carries them has them ignored. */
export const KHAOPAD_OWNED_KEYS = [
  "compare_at_satang",
  "seo",
  "seo_title",
  "seo_description",
  "slug",
  "handle",
  "publish_status",
  "published",
  "collections",
  "tags",
  "promotions",
  "web_status",
] as const;

export type ItemError = {
  ok: false;
  code: "INVALID_ITEM";
  message: string;
  field: string;
  tonbab_product_id: string | null;
  revision: number | null;
};

export function validateProductSyncItem(
  raw: unknown,
): { ok: true; item: ProductSyncItem } | ItemError {
  const fail = (field: string, message: string): ItemError => ({
    ok: false,
    code: "INVALID_ITEM",
    field,
    message,
    tonbab_product_id:
      isObject(raw) && typeof raw.tonbab_product_id === "string"
        ? raw.tonbab_product_id
        : null,
    revision:
      isObject(raw) && Number.isSafeInteger(raw.revision)
        ? (raw.revision as number)
        : null,
  });
  if (!isObject(raw)) return fail("item", "Each item must be an object.");

  const id = str(raw.tonbab_product_id, ID_MAX);
  if (!id) return fail("tonbab_product_id", "tonbab_product_id is required.");
  if (!Number.isSafeInteger(raw.revision) || (raw.revision as number) < 0) {
    return fail("revision", "revision must be a non-negative integer.");
  }
  if (typeof raw.updated_at !== "string" || isNaN(Date.parse(raw.updated_at))) {
    return fail("updated_at", "updated_at must be an ISO-8601 timestamp.");
  }
  if (typeof raw.sell_online !== "boolean") {
    return fail("sell_online", "sell_online must be true or false.");
  }
  const status = raw.status ?? "active";
  if (status !== "active" && status !== "archived" && status !== "deleted") {
    return fail("status", "status must be active, archived or deleted.");
  }

  const name = pair(raw.name, TITLE_MAX);
  if (status !== "deleted" && !name.th && !name.en) {
    return fail("name", "name.th or name.en is required.");
  }
  const description = pair(raw.description, DESCRIPTION_MAX);

  const options: ProductSyncItem["options"] = [];
  if (raw.options !== undefined && raw.options !== null) {
    if (!Array.isArray(raw.options)) {
      return fail("options", "options must be an array.");
    }
    if (raw.options.length > MAX_OPTIONS_PER_PRODUCT) {
      return fail(
        "options",
        `At most ${MAX_OPTIONS_PER_PRODUCT} options per product.`,
      );
    }
    for (const [i, o] of raw.options.entries()) {
      const oname = isObject(o) ? str(o.name, 60) : null;
      if (!oname || !isObject(o) || !Array.isArray(o.values)) {
        return fail(`options[${i}]`, "Each option needs a name and values.");
      }
      const values = o.values
        .map((v) => str(v, 100))
        .filter((v): v is string => Boolean(v));
      options.push({ name: oname, values });
    }
  }

  if (!Array.isArray(raw.variants) || raw.variants.length === 0) {
    if (status === "deleted") {
      // A tombstone may carry no variants.
    } else {
      return fail("variants", "At least one variant is required.");
    }
  }
  const rawVariants = Array.isArray(raw.variants) ? raw.variants : [];
  if (rawVariants.length > MAX_VARIANTS_PER_PRODUCT) {
    return fail(
      "variants",
      `At most ${MAX_VARIANTS_PER_PRODUCT} variants per product.`,
    );
  }
  const ignored = new Set<string>(ownedKeysIn(raw, ""));
  const variants: ProductSyncVariant[] = [];
  const seenSku = new Set<string>();
  for (const [i, v] of rawVariants.entries()) {
    const at = `variants[${i}]`;
    if (!isObject(v)) return fail(at, "Each variant must be an object.");
    const vid = str(v.tonbab_variant_id, ID_MAX);
    if (!vid) return fail(`${at}.tonbab_variant_id`, "Variant id is required.");
    // SKU is the join key: exact, case-sensitive, trimmed (contract §0).
    const sku = str(v.sku, SKU_MAX);
    if (!sku) return fail(`${at}.sku`, "Every variant needs a SKU.");
    if (seenSku.has(sku)) return fail(`${at}.sku`, `Duplicate SKU ${sku}.`);
    seenSku.add(sku);
    if (v.price_satang != null && !isSatang(v.price_satang)) {
      return fail(
        `${at}.price_satang`,
        "price_satang must be a non-negative integer or null.",
      );
    }
    if (v.cost_satang != null && !isSatang(v.cost_satang)) {
      return fail(
        `${at}.cost_satang`,
        "cost_satang must be a non-negative integer.",
      );
    }
    if (v.weight_grams != null && !isSatang(v.weight_grams)) {
      return fail(
        `${at}.weight_grams`,
        "weight_grams must be a non-negative integer.",
      );
    }
    const optionValues = Array.isArray(v.option_values)
      ? v.option_values.map((x) => str(x, 100) ?? "")
      : [];
    if (optionValues.length !== options.length) {
      return fail(
        `${at}.option_values`,
        "option_values needs one value per option.",
      );
    }
    for (const [k, val] of optionValues.entries()) {
      if (!val || !options[k].values.includes(val)) {
        return fail(
          `${at}.option_values`,
          `"${val}" is not a value of option ${options[k].name}.`,
        );
      }
    }
    for (const k of ownedKeysIn(v, `${at}.`)) ignored.add(k);
    variants.push({
      tonbab_variant_id: vid,
      sku,
      barcode: str(v.barcode, 64),
      option_values: optionValues,
      price_satang: (v.price_satang as number | null | undefined) ?? null,
      cost_satang: (v.cost_satang as number | null | undefined) ?? null,
      weight_grams: (v.weight_grams as number | null | undefined) ?? null,
      status: v.status === "archived" ? "archived" : "active",
    });
  }

  const images: ProductSyncImage[] = [];
  const rawImages = Array.isArray(raw.images) ? raw.images : [];
  for (const [i, img] of rawImages.slice(0, MAX_IMAGES_PER_PRODUCT).entries()) {
    if (!isObject(img)) continue;
    const imgId = str(img.id, ID_MAX);
    const url = str(img.url, URL_MAX);
    if (!imgId || !url || !/^https:\/\//i.test(url)) {
      return fail(`images[${i}]`, "Each image needs an id and an https url.");
    }
    const sha = str(img.sha256, 64);
    images.push({
      id: imgId,
      url,
      sha256: sha && /^[0-9a-f]{64}$/i.test(sha) ? sha.toLowerCase() : null,
      alt: str(img.alt, 300),
      position: Number.isSafeInteger(img.position)
        ? (img.position as number)
        : i,
    });
  }
  images.sort((a, b) => a.position - b.position);

  const category =
    isObject(raw.category) && str(raw.category.id, ID_MAX)
      ? {
          id: str(raw.category.id, ID_MAX) as string,
          name: pair(raw.category.name, TITLE_MAX),
        }
      : null;

  return {
    ok: true,
    item: {
      tonbab_product_id: id,
      revision: raw.revision as number,
      updated_at: raw.updated_at,
      sell_online: raw.sell_online,
      status,
      name,
      description,
      brand: str(raw.brand, 200),
      price_includes_vat: raw.price_includes_vat !== false,
      category,
      options,
      variants,
      images,
      ignored_fields: [...ignored].sort(),
    },
  };
}

// ─── Results ────────────────────────────────────────────────

/**
 * Per-item outcome, returned in the same order as the request.
 *
 * - `created`: a new draft product was made (or queued; see `queued`).
 * - `queued`: a draft will be created by a background job within ~1 min.
 * - `linked`: matched an existing Khao Pad product by SKU and linked it.
 * - `updated`: a linked product got the Tonbab-owned fields.
 * - `staged`: stored for the Import screen; nothing on the site changed.
 * - `unchanged`: same revision as already applied (a replay).
 * - `skipped`: not applied; see `reason` (e.g. `stale_revision`).
 * - `error`: see `code` and `message`. Retry only these.
 */
export type ProductSyncResultKind =
  | "created"
  | "queued"
  | "linked"
  | "updated"
  | "staged"
  | "unchanged"
  | "skipped"
  | "error";

export type ProductSyncResult = {
  tonbab_product_id: string | null;
  revision: number | null;
  result: ProductSyncResultKind;
  product_id?: string | null;
  reason?: string;
  code?: string;
  message?: string;
  field?: string;
  ignored_fields?: string[];
  warnings?: string[];
};

// ─── helpers ────────────────────────────────────────────────

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function str(v: unknown, max: number): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t ? t.slice(0, max) : null;
}

function pair(v: unknown, max: number): LocalizedPair {
  if (!isObject(v)) return { th: null, en: null };
  return { th: str(v.th, max), en: str(v.en, max) };
}

function isSatang(v: unknown): v is number {
  return Number.isSafeInteger(v) && (v as number) >= 0;
}

function ownedKeysIn(obj: Record<string, unknown>, prefix: string): string[] {
  return (KHAOPAD_OWNED_KEYS as readonly string[])
    .filter((k) => k in obj)
    .map((k) => prefix + k);
}
