/**
 * Admin "new promotion" form → promotions contract body
 * (contracts/connectors/promotions.md §2). The result is validated by
 * the same `validatePromotionUpsert` a connector's push goes through, so
 * this only maps fields and catches what the form itself can know.
 */
import { parseBahtToSatang } from "$plugins/shop/money";
import type {
  PromotionTargets,
  PromotionUpsert,
  PromotionValue,
} from "$lib/server/connectors/promotions-contract";

export const ADMIN_PROMOTION_TYPES = [
  "amount_off_products",
  "amount_off_order",
  "buy_x_get_y",
  "gift_with_purchase",
  "free_gift",
  "free_shipping",
  "spend_tiers",
] as const;

type Fail = { ok: false; error: string };
type Built = { ok: true; body: PromotionUpsert } | Fail;

const str = (fd: FormData, k: string) => String(fd.get(k) ?? "").trim();
const int = (fd: FormData, k: string): number | null => {
  const v = str(fd, k);
  if (!v) return null;
  const n = Number(v);
  return Number.isSafeInteger(n) && n > 0 ? n : NaN;
};
const baht = (fd: FormData, k: string): number | null | undefined => {
  const v = str(fd, k);
  if (!v) return null;
  const s = parseBahtToSatang(v);
  return s === null ? undefined : s;
};
/** SKUs typed one per line or separated by commas / spaces. */
const list = (fd: FormData, k: string) =>
  str(fd, k)
    .split(/[\s,]+/)
    .map((x) => x.trim())
    .filter(Boolean);

function targetsFrom(fd: FormData, prefix: string): PromotionTargets | Fail {
  const scope = str(fd, `${prefix}_scope`) || "all";
  if (scope === "variants") {
    const skus = list(fd, `${prefix}_skus`);
    if (!skus.length) return { ok: false, error: "List at least one SKU" };
    return { scope: "variants", variant_skus: skus };
  }
  if (scope === "products") {
    const skus = list(fd, `${prefix}_skus`);
    if (!skus.length) return { ok: false, error: "List at least one SKU" };
    return { scope: "products", product_skus: skus };
  }
  if (scope === "collections") {
    const ref = str(fd, `${prefix}_collection`);
    if (!ref) return { ok: false, error: "Choose a collection" };
    return { scope: "collections", collection_refs: [ref] };
  }
  return { scope: "all" };
}

const isError = (x: unknown): x is Fail =>
  typeof x === "object" && x !== null && "ok" in x;

function valueFrom(fd: FormData): PromotionValue | Fail {
  const kind = str(fd, "value_kind") === "fixed" ? "fixed" : "percent";
  if (kind === "percent") {
    const percent = Number(str(fd, "value_percent"));
    if (!Number.isFinite(percent) || percent <= 0 || percent > 100)
      return { ok: false, error: "Percent must be between 0 and 100" };
    const cap = baht(fd, "max_discount_baht");
    if (cap === undefined)
      return { ok: false, error: "Cap must be a baht amount" };
    return {
      kind,
      percent: Math.round(percent * 100) / 100,
      max_discount_satang: cap,
    };
  }
  const fixed = baht(fd, "value_baht");
  if (!fixed) return { ok: false, error: "Enter a positive baht amount" };
  return {
    kind,
    fixed_satang: fixed,
    applies_on_each_item: fd.get("each_item") === "on",
  };
}

/**
 * A `datetime-local` value ("2027-01-31T23:59") is the admin's wall
 * clock in Bangkok (UTC+7); returns the UTC ISO string, or null when
 * the value is not a date.
 */
export function wallClockToIso(value: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(value)) return null;
  const withSeconds = value.length === 16 ? `${value}:00` : value;
  const d = new Date(`${withSeconds}+07:00`);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** The reverse, for prefilling a `datetime-local` field. */
export function isoToWallClock(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return new Date(d.getTime() + 7 * 3600_000).toISOString().slice(0, 16);
}

/** A promotion's title in `locale`, else its canonical title. */
export function promotionTitle(
  title: string | null,
  localizationsJson: string | null,
  locale: string,
): string | null {
  if (localizationsJson) {
    try {
      const map = JSON.parse(localizationsJson) as Record<string, unknown>;
      const own = map?.[locale];
      if (typeof own === "string" && own.trim()) return own;
    } catch {
      // A malformed column falls back to the canonical title.
    }
  }
  return title;
}

/** A v2 promotion's plain percent or fixed amount, when it has one. */
export function promotionValue(
  valueJson: string | null,
): { percent: number | null; satang: number | null } | null {
  if (!valueJson) return null;
  try {
    const v = JSON.parse(valueJson) as {
      kind?: string;
      percent?: number;
      fixed_satang?: number;
    };
    // A zero value (tiers, buy X get Y keep theirs elsewhere) is not a value.
    if (v?.kind === "percent" && typeof v.percent === "number" && v.percent > 0)
      return { percent: v.percent, satang: null };
    if (
      v?.kind === "fixed" &&
      typeof v.fixed_satang === "number" &&
      v.fixed_satang > 0
    )
      return { percent: null, satang: v.fixed_satang };
  } catch {
    // Not a value we can summarise.
  }
  return null;
}

export function buildPromotionBody(fd: FormData): Built {
  const type = str(fd, "type") as PromotionUpsert["type"];
  if (!(ADMIN_PROMOTION_TYPES as readonly string[]).includes(type))
    return { ok: false, error: "Choose a promotion type" };
  // Either language is enough: a Thai shop owner should not have to
  // invent an English title. The canonical title is the English one
  // when given, else the Thai one.
  const titleEn = str(fd, "title");
  const titleTh = str(fd, "title_th");
  const title = titleEn || titleTh;
  if (!title) return { ok: false, error: "Enter a title" };
  const method = str(fd, "method") === "automatic" ? "automatic" : "code";

  const body: PromotionUpsert = {
    version: 1,
    title,
    status: "active",
    type,
    method,
  };
  if (titleTh)
    body.title_localizations = titleEn
      ? { en: titleEn, th: titleTh }
      : { th: titleTh };

  if (type === "amount_off_products" || type === "amount_off_order") {
    const v = valueFrom(fd);
    if (isError(v)) return v;
    body.value = v;
  }
  if (type === "amount_off_products") {
    const t = targetsFrom(fd, "target");
    if (isError(t)) return t;
    body.targets = {
      ...t,
      exclude_on_sale: fd.get("exclude_on_sale") === "on",
    };
  }

  const minSubtotal = baht(fd, "min_subtotal_baht");
  if (minSubtotal === undefined)
    return { ok: false, error: "Minimum must be a baht amount" };
  const minQty = int(fd, "min_quantity");
  if (Number.isNaN(minQty))
    return { ok: false, error: "Minimum quantity must be a whole number" };
  if (minSubtotal != null && minQty != null)
    return {
      ok: false,
      error: "Use a minimum amount or a minimum quantity, not both",
    };
  if (minSubtotal != null)
    body.conditions = { min_subtotal_satang: minSubtotal };
  if (minQty != null) body.conditions = { min_quantity: minQty };

  if (type === "buy_x_get_y") {
    const buys = targetsFrom(fd, "buy");
    if (isError(buys)) return buys;
    const gets = targetsFrom(fd, "get");
    if (isError(gets)) return gets;
    const buyQty = int(fd, "buy_quantity");
    const getQty = int(fd, "get_quantity");
    if (!buyQty || !getQty)
      return {
        ok: false,
        error: "Enter how many to buy and how many they get",
      };
    const percent = Number(str(fd, "get_percent") || "100");
    if (!Number.isFinite(percent) || percent <= 0 || percent > 100)
      return { ok: false, error: "Percent must be between 0 and 100" };
    body.conditions = {
      ...body.conditions,
      buys: { items: buys, quantity: buyQty },
    };
    body.rewards = { items: gets, quantity: getQty, percent };
    const limit = int(fd, "uses_per_order");
    if (Number.isNaN(limit))
      return { ok: false, error: "Uses per order must be a whole number" };
    if (limit) body.uses_per_order_limit = limit;
  }

  if (type === "gift_with_purchase" || type === "free_gift") {
    const sku = str(fd, "gift_sku");
    if (!sku) return { ok: false, error: "Enter the gift's SKU" };
    const qty = int(fd, "gift_quantity") ?? 1;
    if (Number.isNaN(qty))
      return { ok: false, error: "Gift quantity must be a whole number" };
    body.rewards = {
      gift_variant_sku: sku,
      quantity: qty,
      auto_add: true,
      when_out_of_stock: "skip",
    };
    if (
      type === "gift_with_purchase" &&
      str(fd, "buy_scope") &&
      str(fd, "buy_scope") !== "all"
    ) {
      const buys = targetsFrom(fd, "buy");
      if (isError(buys)) return buys;
      body.conditions = {
        ...body.conditions,
        buys: { items: buys, quantity: int(fd, "buy_quantity") || 1 },
      };
    }
  }

  if (type === "free_shipping") {
    const max = baht(fd, "max_shipping_baht");
    if (max === undefined)
      return { ok: false, error: "Shipping limit must be a baht amount" };
    if (max != null) body.max_shipping_satang = max;
  }

  if (type === "spend_tiers") {
    const tiers: { min_subtotal_satang: number; value: PromotionValue }[] = [];
    for (let i = 1; i <= 3; i++) {
      const min = baht(fd, `tier${i}_min_baht`);
      const off = baht(fd, `tier${i}_off_baht`);
      if (min === undefined || off === undefined)
        return { ok: false, error: `Tier ${i}: enter baht amounts` };
      if (min == null && off == null) continue;
      if (!min || !off)
        return { ok: false, error: `Tier ${i}: enter both amounts` };
      tiers.push({
        min_subtotal_satang: min,
        value: { kind: "fixed", fixed_satang: off },
      });
    }
    if (!tiers.length) return { ok: false, error: "Add at least one tier" };
    body.conditions = { tiers };
  }

  const combines = {
    product: fd.get("combines_product") === "on",
    order: fd.get("combines_order") === "on",
    shipping: fd.get("combines_shipping") === "on",
  };
  if (combines.product || combines.order || combines.shipping)
    body.combines_with = combines;

  const total = int(fd, "max_redemptions");
  const perCustomer = int(fd, "max_per_customer");
  if (Number.isNaN(total) || Number.isNaN(perCustomer))
    return { ok: false, error: "Limits must be whole numbers" };
  if (total || perCustomer)
    body.caps = {
      total_uses: total ?? null,
      per_customer: perCustomer ?? null,
    };

  const startsAt = str(fd, "starts_at");
  const endsAt = str(fd, "ends_at");
  if (startsAt) {
    const iso = wallClockToIso(startsAt);
    if (!iso) return { ok: false, error: "Enter a valid start date" };
    body.starts_at = iso;
  }
  if (endsAt) {
    const iso = wallClockToIso(endsAt);
    if (!iso) return { ok: false, error: "Enter a valid end date" };
    body.ends_at = iso;
  }

  if (method === "code") {
    if (str(fd, "code_kind") === "unique") {
      const days = int(fd, "code_expiry_days");
      const uses = int(fd, "code_max_uses") ?? 1;
      if (Number.isNaN(days) || Number.isNaN(uses))
        return { ok: false, error: "Code limits must be whole numbers" };
      body.code_set = {
        kind: "unique",
        unique: {
          max_uses_per_code: uses,
          expiry: days
            ? { mode: "relative", days_from_issue: days }
            : { mode: "none" },
          bind: str(fd, "code_bind") === "email" ? "email" : "none",
        },
      };
    } else {
      const code = str(fd, "shared_code").toUpperCase();
      if (!code) return { ok: false, error: "Enter the code shoppers type" };
      body.code_set = { kind: "shared", shared_code: code };
    }
  }
  return { ok: true, body };
}

/** Random personal codes: `PREFIX-XXXXXXXX`, no 0/O/1/I to misread. */
export function generateCodes(prefix: string, count: number): string[] {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const p = prefix
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, 12);
  const out = new Set<string>();
  while (out.size < count) {
    const bytes = new Uint8Array(8);
    crypto.getRandomValues(bytes);
    const body = [...bytes].map((b) => alphabet[b % alphabet.length]).join("");
    out.add(p ? `${p}-${body}` : body);
  }
  return [...out];
}

/** CSV cell: quoted when needed; a leading = + - @ is neutralised. */
export function csvCell(v: string | number | null | undefined): string {
  let s = v == null ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
