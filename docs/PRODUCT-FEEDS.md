# Product feeds

Catalog feeds for shopping and ads channels, all built from one loader
(`src/lib/server/shop/feeds/catalog.ts`) and rendered per channel
(`formats.ts`). Public, no auth, cached at the edge for an hour.

| URL                                                                 | Channel                              | Format                   |
| ------------------------------------------------------------------- | ------------------------------------ | ------------------------ |
| `/feeds/google-merchant.xml`, `/feeds/google-merchant-<locale>.xml` | Google Merchant Center               | RSS 2.0 + `g:` namespace |
| `/feeds/meta.csv`, `/feeds/meta-<locale>.csv`                       | Meta (Facebook / Instagram) catalog  | CSV                      |
| `/feeds/meta.xml`, `/feeds/meta-<locale>.xml`                       | Meta catalog                         | RSS 2.0 + `g:` namespace |
| `/feeds/tiktok.csv`, `/feeds/tiktok-<locale>.csv`                   | TikTok catalog                       | CSV (`sku_id` key)       |
| `/feeds/openai.jsonl`, `/feeds/openai-<locale>.jsonl`               | OpenAI product feed (discovery only) | JSON Lines               |

Without a locale suffix the site's default locale is used. Register one
feed per locale in each channel (Merchant Center: one feed per language).

## Query parameters

- `country=XX`: target country (ISO alpha-2, default `TH`). Drives the
  shipping quote, tax-inclusive pricing and OpenAI `target_countries`.
- `utm_source=name`: tags every item link with `utm_source=name&utm_medium=product_feed`.
  Meta, TikTok and OpenAI feeds default to `facebook`, `tiktok` and
  `chatgpt`; Google links stay untagged (Google auto-tags clicks). An
  empty `utm_source=` turns tagging off.

## Item rules

- One item per active variant of every active product. Multi-variant
  products share `item_group_id` (the product id) and link to the
  product page with `?variant=<sku>`.
- Item id: the variant SKU, or the variant id when there is no SKU.
  Changing a SKU changes the feed id.
- Out-of-stock variants are listed as `out_of_stock` (Meta/TikTok:
  `out of stock`), using the cart's stock rules (default location,
  reserved units subtracted, untracked / continue-selling = in stock,
  bundles limited by their scarcest component).
- On sale (`compare_at` above the price): `price` = compare-at,
  `sale_price` = the charged price. No sale effective dates are sent:
  the engine has no scheduled sale prices yet.
- Prices are tax-inclusive. When the store adds tax at checkout
  (`pricesIncludeTax: false`), the target country's rate is added to
  taxable variants (except for `country=US`, where Google expects
  pre-tax prices).
- `gtin` comes from the variant barcode when it is a valid GTIN-8/12/13/14.
  Otherwise the SKU is sent as `mpn`; with neither, Google gets
  `identifier_exists=no`.
- `brand` is the product vendor, falling back to the site name.
- `color`, `size` and `material` come from option names (`Color`/`Colour`/`สี`,
  `Size`/`ขนาด`, `Material`/`วัสดุ`). OpenAI also gets every option in
  `variant_dict`.
- Images: the variant image (or the product's featured image), plus the
  product's other images as `additional_image_link`.
- Shipping: the cheapest method the store's shipping table quotes for
  one unit of the variant to the target country.
- Descriptions are plain text (Markdown stripped), at most 5000 characters.

## Data ownership

Feeds read price, compare-at, stock and barcode from the shop tables.
Stock or barcode written by an external system must go through the
service methods / Admin API, never a direct D1 write, so `updated_at`
moves and caches are purged. Run one Meta or TikTok catalog per pixel
or business account: if marketplace or social-shop listings are managed
elsewhere, don't also register these feeds for the same account.
