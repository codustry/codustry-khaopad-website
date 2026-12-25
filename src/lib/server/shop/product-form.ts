/**
 * Form parsing for the product editor (create and edit post the same
 * field names). Pure functions over FormData, so the rules are unit
 * tested without a database.
 *
 * Money goes through `parseBahtToSatang` exactly as before; nothing
 * here computes a price or touches stock. Stock fields are only
 * validated: the actions hand them to `createProduct` (initial on-hand)
 * or `adjustInventory` (edits), which own the ledger semantics.
 */
import { parseBahtToSatang } from "$plugins/shop/money";
import {
  DEFAULT_VARIANT_KEY,
  MAX_OPTIONS,
  MAX_OPTION_VALUES,
  MAX_VARIANTS,
  parseComboKey,
  parseOptionValues,
  type OptionDraft,
} from "$lib/shop/variant-matrix";
import { MAX_PRODUCT_MEDIA } from "$lib/shop/gallery";
import { toGrams, type WeightUnit } from "$lib/shop/pricing";

export const MAX_TAGS = 50;
export const MAX_TAG_LENGTH = 60;
/** Same bound the existing adjust action enforces. */
export const MAX_STOCK_DELTA = 1_000_000;

export type FieldError = { error: string; field: string };

export type VariantFields = {
  priceSatang: number;
  compareAtSatang: number | null;
  sku: string | null;
  barcode: string | null;
  mediaId: string | null;
};

const MEDIA_ID = /^[A-Za-z0-9_-]{1,64}$/;

function str(fd: FormData, name: string): string {
  return String(fd.get(name) ?? "").trim();
}

/** Repeated `tags` fields: trimmed, de-duplicated case-insensitively. */
export function parseTags(fd: FormData): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of fd.getAll("tags")) {
    const tag = String(raw).trim().slice(0, MAX_TAG_LENGTH);
    const key = tag.toLocaleLowerCase();
    if (!tag || seen.has(key)) continue;
    seen.add(key);
    out.push(tag);
    if (out.length >= MAX_TAGS) break;
  }
  return out;
}

/** Repeated id fields (collection ids), unique, id-shaped only. */
export function parseIdList(fd: FormData, name: string): string[] {
  const out = new Set<string>();
  for (const raw of fd.getAll(name)) {
    const id = String(raw).trim();
    if (MEDIA_ID.test(id)) out.add(id);
  }
  return [...out];
}

/** Optional media id field: "" → null, junk → null. */
export function parseMediaId(fd: FormData, name: string): string | null {
  const id = str(fd, name);
  return MEDIA_ID.test(id) ? id : null;
}

/** Parallel `option_name` / `option_values` fields from the create form. */
export function parseOptions(fd: FormData): OptionDraft[] | FieldError {
  const names = fd.getAll("option_name").map((v) => String(v).trim());
  const values = fd.getAll("option_values").map((v) => String(v));
  const options: OptionDraft[] = [];
  const seenNames = new Set<string>();
  names.forEach((name, i) => {
    const vals = parseOptionValues(values[i] ?? "");
    if (!name && vals.length === 0) return; // an untouched blank row
    options.push({ name: name.slice(0, 100), values: vals });
  });
  if (options.length > MAX_OPTIONS) {
    return { error: `At most ${MAX_OPTIONS} options`, field: "option_name" };
  }
  for (const opt of options) {
    if (!opt.name) {
      return { error: "Every option needs a name", field: "option_name" };
    }
    const key = opt.name.toLocaleLowerCase();
    if (seenNames.has(key)) {
      return {
        error: `Option "${opt.name}" is listed twice`,
        field: "option_name",
      };
    }
    seenNames.add(key);
    if (opt.values.length === 0) {
      return {
        error: `Option "${opt.name}" needs at least one value`,
        field: "option_values",
      };
    }
    if (opt.values.length > MAX_OPTION_VALUES) {
      return {
        error: `Option "${opt.name}" has more than ${MAX_OPTION_VALUES} values`,
        field: "option_values",
      };
    }
  }
  const combos = options.reduce((n, o) => n * o.values.length, 1);
  if (combos > MAX_VARIANTS) {
    return {
      error: `At most ${MAX_VARIANTS} variants per product`,
      field: "option_values",
    };
  }
  return options;
}

/** Price, compare-at, SKU, barcode and image for one variant row. */
export function parseVariantFields(
  fd: FormData,
  prefix: string,
): VariantFields | FieldError {
  const priceSatang = parseBahtToSatang(str(fd, `${prefix}_price`));
  if (priceSatang === null) {
    return {
      error: "Variant price must be a positive number (e.g. 199.50)",
      field: `${prefix}_price`,
    };
  }
  const compareInput = str(fd, `${prefix}_compare_at`);
  let compareAtSatang: number | null = null;
  if (compareInput) {
    compareAtSatang = parseBahtToSatang(compareInput);
    if (compareAtSatang === null) {
      return {
        error: "Compare-at price must be a positive number",
        field: `${prefix}_compare_at`,
      };
    }
  }
  const sku = str(fd, `${prefix}_sku`).slice(0, 64);
  const barcode = str(fd, `${prefix}_barcode`).slice(0, 64);
  return {
    priceSatang,
    compareAtSatang,
    sku: sku || null,
    barcode: barcode || null,
    mediaId: parseMediaId(fd, `${prefix}_media`),
  };
}

/** A whole number of units in [min, MAX_STOCK_DELTA]; "" reads as 0. */
export function parseStockInt(raw: string, min: number): number | null {
  const s = raw.trim();
  if (s === "") return 0;
  if (!/^-?\d+$/.test(s)) return null;
  const n = Number(s);
  if (!Number.isSafeInteger(n) || n < min || Math.abs(n) > MAX_STOCK_DELTA) {
    return null;
  }
  return n;
}

export type NewVariantRow = VariantFields & {
  /** Value indices into the parsed options; [] for the default variant. */
  combo: number[];
  initialOnHand: number;
};

/**
 * The create form's variant rows (`variant_key` repeated). Every
 * combination of the options must be present exactly once, so a row the
 * browser dropped cannot silently create a product with a missing size.
 */
export function parseNewVariants(
  fd: FormData,
  options: OptionDraft[],
): NewVariantRow[] | FieldError {
  const keys = fd.getAll("variant_key").map((k) => String(k));
  const expected = options.reduce((n, o) => n * o.values.length, 1);
  const seen = new Set<string>();
  const rows: NewVariantRow[] = [];
  for (const key of keys) {
    const combo = parseComboKey(key);
    if (
      !combo ||
      seen.has(key) ||
      combo.length !== options.length ||
      combo.some((vi, oi) => vi >= (options[oi]?.values.length ?? 0)) ||
      (options.length === 0 && key !== DEFAULT_VARIANT_KEY)
    ) {
      return {
        error: "The variant list does not match the options",
        field: "variant_key",
      };
    }
    seen.add(key);
    const prefix = `variant_${key}`;
    const fields = parseVariantFields(fd, prefix);
    if ("error" in fields) return fields;
    const stock = parseStockInt(str(fd, `${prefix}_stock`), 0);
    if (stock === null) {
      return {
        error: "Stock must be a whole number of 0 or more",
        field: `${prefix}_stock`,
      };
    }
    rows.push({ ...fields, combo, initialOnHand: stock });
  }
  if (rows.length !== expected) {
    return {
      error: "The variant list does not match the options",
      field: "variant_key",
    };
  }
  const skus = rows.map((r) => r.sku).filter((s): s is string => Boolean(s));
  const dup = skus.find((s, i) => skus.indexOf(s) !== i);
  if (dup) {
    return {
      error: `SKU "${dup}" is used by more than one variant`,
      field: "sku",
    };
  }
  return rows;
}

/** Existing variant ids on the edit form, from their (always posted) price keys. */
export function existingVariantIds(fd: FormData): string[] {
  const ids: string[] = [];
  for (const key of fd.keys()) {
    const match = /^variant_(.+)_price$/.exec(key);
    if (match) ids.push(match[1]);
  }
  return ids;
}

/**
 * Cost per item, weight and the overselling switch for one variant row.
 * Each key is present only when its field was posted, so a form that
 * does not render a field never clears it.
 */
export type VariantExtras = {
  costSatang?: number | null;
  weightGrams?: number | null;
  continueSelling?: boolean;
};

export function parseVariantExtras(
  fd: FormData,
  prefix: string,
): VariantExtras | FieldError {
  const out: VariantExtras = {};
  if (fd.has(`${prefix}_cost`)) {
    const raw = str(fd, `${prefix}_cost`);
    if (raw === "") {
      out.costSatang = null;
    } else {
      const cost = parseBahtToSatang(raw);
      if (cost === null) {
        return {
          error: "Cost per item must be a number of 0 or more (e.g. 80.00)",
          field: `${prefix}_cost`,
        };
      }
      out.costSatang = cost;
    }
  }
  if (fd.has(`${prefix}_weight`)) {
    const unitRaw = str(fd, `${prefix}_weight_unit`);
    const unit: WeightUnit = unitRaw === "kg" ? "kg" : "g";
    const grams = toGrams(str(fd, `${prefix}_weight`), unit);
    if (grams === undefined) {
      return {
        error: "Weight must be a number of 0 or more, up to 1,000 kg",
        field: `${prefix}_weight`,
      };
    }
    out.weightGrams = grams;
  }
  // A checkbox posts nothing when off, so a hidden marker says the
  // switch was on the form.
  if (fd.has(`${prefix}_continue_selling_present`)) {
    out.continueSelling = fd.get(`${prefix}_continue_selling`) === "on";
  }
  return out;
}

/**
 * The gallery as posted: repeated `gallery_media_id` with a parallel
 * `gallery_alt`, in display order. Null when the form has no gallery
 * (`gallery_present` missing), so the save leaves it alone.
 */
export function parseGallery(
  fd: FormData,
): Array<{ mediaId: string; alt: string | null }> | null {
  if (!fd.has("gallery_present")) return null;
  const ids = fd.getAll("gallery_media_id").map((v) => String(v).trim());
  const alts = fd.getAll("gallery_alt").map((v) => String(v));
  const seen = new Set<string>();
  const out: Array<{ mediaId: string; alt: string | null }> = [];
  ids.forEach((mediaId, i) => {
    if (!MEDIA_ID.test(mediaId) || seen.has(mediaId)) return;
    seen.add(mediaId);
    const alt = (alts[i] ?? "").replace(/\s+/g, " ").trim().slice(0, 500);
    out.push({ mediaId, alt: alt || null });
  });
  return out.slice(0, MAX_PRODUCT_MEDIA);
}
