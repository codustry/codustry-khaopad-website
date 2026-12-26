/**
 * Channel renderers for the product feed catalog (catalog.ts).
 *
 * - `google`  — Google Merchant Center RSS 2.0 with the `g:` namespace
 *   (https://support.google.com/merchants/answer/7052112).
 * - `metaXml` — the same RSS dialect for Meta Commerce Manager, which
 *   reads Google-format XML; availability uses Meta's spaced values.
 * - `metaCsv` — Meta catalog data-feed CSV.
 * - `tiktokCsv` — TikTok catalog data-feed CSV (`sku_id` key column).
 * - `openaiJsonl` — OpenAI product feed, one JSON object per line
 *   (https://developers.openai.com/commerce/specs/file-upload/products).
 *   Discovery only: `is_eligible_checkout` is always false.
 *
 * Renderers are pure; links are already tagged by the caller.
 */
import { escapeXml } from "$lib/server/xml";
import type { FeedCatalog, FeedItem } from "./catalog";

export function money(satang: number, currency: string): string {
  return `${(satang / 100).toFixed(2)} ${currency}`;
}

function shippingTuple(item: FeedItem, currency: string): string {
  if (!item.shipping) return "";
  // country:region:service:price — commas and colons in the service
  // name would split the tuple, so they are replaced.
  const service = item.shipping.service.replace(/[:,]/g, " ").trim();
  return `${item.shipping.country}::${service}:${money(item.shipping.priceSatang, currency)}`;
}

// ─── XML (Google, Meta) ─────────────────────────────────────

function xmlItem(
  item: FeedItem,
  currency: string,
  availability: (a: FeedItem["availability"]) => string,
): string {
  const t = (tag: string, value: string | null | undefined) =>
    value ? `      <g:${tag}>${escapeXml(value)}</g:${tag}>` : null;
  const lines: (string | null)[] = [
    t("id", item.id),
    t("item_group_id", item.itemGroupId),
    t("title", item.title),
    t("description", item.description),
    t("link", item.link),
    t("image_link", item.imageLink),
    ...item.additionalImageLinks.map((u) => t("additional_image_link", u)),
    t("availability", availability(item.availability)),
    t("price", money(item.priceSatang, currency)),
    item.salePriceSatang != null
      ? t("sale_price", money(item.salePriceSatang, currency))
      : null,
    t("condition", item.condition),
    t("brand", item.brand?.slice(0, 70)),
    t("gtin", item.gtin),
    t("mpn", item.mpn),
    !item.gtin && !item.mpn ? t("identifier_exists", "no") : null,
    t("product_type", item.productType),
    t("color", item.color),
    t("size", item.size),
    t("material", item.material),
    item.weightGrams ? t("shipping_weight", `${item.weightGrams} g`) : null,
    item.shipping
      ? [
          "      <g:shipping>",
          `        <g:country>${escapeXml(item.shipping.country)}</g:country>`,
          `        <g:service>${escapeXml(item.shipping.service)}</g:service>`,
          `        <g:price>${escapeXml(money(item.shipping.priceSatang, currency))}</g:price>`,
          "      </g:shipping>",
        ].join("\n")
      : null,
  ];
  return `    <item>\n${lines.filter(Boolean).join("\n")}\n    </item>`;
}

function rss(
  catalog: FeedCatalog,
  description: string,
  availability: (a: FeedItem["availability"]) => string,
): string {
  const items = catalog.items
    .map((i) => xmlItem(i, catalog.currency, availability))
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:g="http://base.google.com/ns/1.0">
  <channel>
    <title>${escapeXml(catalog.siteName)}</title>
    <link>${escapeXml(`${catalog.origin}/${catalog.locale}`)}</link>
    <description>${escapeXml(description)}</description>
${items ? `${items}\n` : ""}  </channel>
</rss>`;
}

const spaced = (a: FeedItem["availability"]) =>
  a === "in_stock" ? "in stock" : "out of stock";

export function renderGoogleXml(catalog: FeedCatalog): string {
  return rss(catalog, "Product feed for Google Merchant Center.", (a) => a);
}

export function renderMetaXml(catalog: FeedCatalog): string {
  return rss(catalog, "Product catalog feed for Meta.", spaced);
}

// ─── CSV (Meta, TikTok) ─────────────────────────────────────

/** RFC 4180 cell: quoted when it holds a comma, quote or line break. */
export function csvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return "";
  const s = String(value);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function csv(header: string[], rows: (string | number | null)[][]): string {
  return (
    [header, ...rows].map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n"
  );
}

function commonCsvRow(item: FeedItem, currency: string) {
  return [
    item.itemGroupId,
    item.title,
    item.description,
    spaced(item.availability),
    item.condition,
    money(item.priceSatang, currency),
    item.salePriceSatang != null ? money(item.salePriceSatang, currency) : null,
    item.link,
    item.imageLink,
    item.additionalImageLinks.join(","),
    item.brand,
    item.gtin,
    item.mpn,
    item.productType,
    item.color,
    item.size,
    item.material,
    shippingTuple(item, currency),
    item.weightGrams ? `${item.weightGrams} g` : null,
  ];
}

const COMMON_CSV_HEADER = [
  "item_group_id",
  "title",
  "description",
  "availability",
  "condition",
  "price",
  "sale_price",
  "link",
  "image_link",
  "additional_image_link",
  "brand",
  "gtin",
  "mpn",
  "product_type",
  "color",
  "size",
  "material",
  "shipping",
  "shipping_weight",
];

export function renderMetaCsv(catalog: FeedCatalog): string {
  return csv(
    ["id", ...COMMON_CSV_HEADER],
    catalog.items.map((i) => [i.id, ...commonCsvRow(i, catalog.currency)]),
  );
}

export function renderTiktokCsv(catalog: FeedCatalog): string {
  return csv(
    ["sku_id", ...COMMON_CSV_HEADER],
    catalog.items.map((i) => [i.id, ...commonCsvRow(i, catalog.currency)]),
  );
}

// ─── JSONL (OpenAI) ─────────────────────────────────────────

export function renderOpenAiJsonl(catalog: FeedCatalog): string {
  const { currency } = catalog;
  const lines = catalog.items.map((item) => {
    const row: Record<string, unknown> = {
      item_id: item.id,
      title: item.title,
      description: item.description,
      url: item.link,
      brand: item.brand ?? catalog.siteName,
      seller_name: catalog.siteName,
      seller_url: `${catalog.origin}/${catalog.locale}`,
      availability: item.availability,
      price: money(item.priceSatang, currency),
      target_countries: [catalog.country],
      condition: item.condition,
      is_eligible_search: true,
      is_eligible_checkout: false,
    };
    if (item.imageLink) row.image_url = item.imageLink;
    if (item.additionalImageLinks.length) {
      row.additional_image_urls = item.additionalImageLinks;
    }
    if (item.salePriceSatang != null) {
      row.sale_price = money(item.salePriceSatang, currency);
    }
    if (item.itemGroupId) {
      row.group_id = item.itemGroupId;
      row.listing_has_variations = true;
      if (Object.keys(item.options).length) row.variant_dict = item.options;
    }
    if (item.gtin) row.gtin = item.gtin;
    if (item.mpn) row.mpn = item.mpn;
    if (item.productType) row.product_category = item.productType;
    if (item.color) row.color = item.color;
    if (item.size) row.size = item.size;
    if (item.material) row.material = item.material;
    if (item.weightGrams) {
      row.weight = String(item.weightGrams);
      row.item_weight_unit = "g";
    }
    if (item.shipping) row.shipping = shippingTuple(item, currency);
    return JSON.stringify(row);
  });
  return lines.length ? `${lines.join("\n")}\n` : "";
}
