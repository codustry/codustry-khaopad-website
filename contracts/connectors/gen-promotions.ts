/**
 * Generates the Promotions v2 contract fixtures in ./fixtures/.
 *
 *   npx tsx contracts/connectors/gen-promotions.ts
 *
 * Deterministic: the same input always produces the same bytes, and
 * `promotions-contract.test.ts` fails when a committed fixture differs
 * from what this file builds. Webhook signatures are real HMACs over the
 * exact body bytes, keyed with the shared test webhook secret (the same
 * one `webhook.order.paid.headers.json` uses).
 */
import { createHmac } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const FIXTURES_DIR = fileURLToPath(
  new URL("./fixtures/", import.meta.url),
);

/** Shared contract test secret. Never a real secret. */
export const TEST_WEBHOOK_SECRET =
  "whsec_test_9c1d7e2a4b6f8011aa22bb33cc44dd55";

const json = (o: unknown) => JSON.stringify(o, null, 2) + "\n";

/** round(n / d), .5 up, non-negative integers only (same rule as totals.ts). */
function roundHalfUp(n: number, d: number): number {
  const q = Math.floor(n / d);
  return 2 * (n % d) >= d ? q + 1 : q;
}

/** Largest remainder, tie-break remainder DESC then id ASC (as totals.ts). */
function hamilton(lines: { id: string; amount: number }[], total: number) {
  const sum = lines.reduce((s, l) => s + l.amount, 0);
  const shares = lines.map((l) => ({
    id: l.id,
    floor: Math.floor((total * l.amount) / sum),
    rem: (total * l.amount) % sum,
  }));
  let left = total - shares.reduce((s, x) => s + x.floor, 0);
  const order = [...shares].sort(
    (a, b) => b.rem - a.rem || (a.id < b.id ? -1 : 1),
  );
  const bonus = new Set<string>();
  for (const s of order) {
    if (left-- <= 0) break;
    bonus.add(s.id);
  }
  return new Map(
    shares.map((s) => [s.id, s.floor + (bonus.has(s.id) ? 1 : 0)]),
  );
}

export function buildPromotionFixtures(
  dir = FIXTURES_DIR,
): Record<string, string> {
  const out: Record<string, string> = {};
  const secret = TEST_WEBHOOK_SECRET;

  // ── Promotion upsert: personal-code gift with purchase ───────
  const gwpUpsert = {
    version: 3,
    title: "Free mini with ฿1,500",
    title_localizations: {
      th: "ซื้อครบ ฿1,500 รับมินิฟรี",
      en: "Free mini with ฿1,500",
    },
    status: "active",
    type: "gift_with_purchase",
    class: "product",
    method: "code",
    value: null,
    targets: null,
    conditions: {
      min_subtotal_satang: 150000,
      min_quantity: null,
      buys: null,
      tiers: null,
    },
    rewards: {
      gift_variant_sku: "MINI-5ML",
      quantity: 1,
      auto_add: true,
      when_out_of_stock: "skip",
    },
    eligibility: {
      customers: "all",
      customer_refs: [],
      emails: [],
      phones: [],
      segment: null,
      signed_in_only: false,
    },
    combines_with: { product: false, order: true, shipping: true },
    uses_per_order_limit: null,
    starts_at: "2026-12-25T17:00:00Z",
    ends_at: "2027-01-31T16:59:59Z",
    caps: { total_uses: null, per_customer: 1, budget_satang: null },
    redemption_scope: "global",
    offline_policy: "accept",
    campaign_id: "cmp_newyear",
    priority: 0,
    code_set: {
      kind: "unique",
      unique: {
        max_uses_per_code: 1,
        expiry: { mode: "relative", days_from_issue: 7 },
        bind: "email_or_phone",
      },
    },
  };
  out["discounts.put.request.json"] = json(gwpUpsert);
  out["discounts.put.response.json"] = json({
    id: "dsc_9f2",
    external_id: "prm_01JGWP",
    version: 3,
    applied: true,
    status: "active",
    warnings: [],
  });
  out["discounts.put.stale.response.json"] = json({
    id: "dsc_9f2",
    external_id: "prm_01JGWP",
    version: 3,
    applied: false,
    reason: "stale_version",
    status: "active",
    warnings: [],
  });
  out["discounts.put.unsupported.response.json"] = json({
    error: {
      code: "unsupported_feature",
      message: "This site can't run part of this promotion.",
      request_id: "req_01J0PRM",
      details: {
        features: [
          {
            feature: "gift_variant_not_found",
            path: "rewards.gift_variant_sku",
            sku: "MINI-5ML",
          },
        ],
      },
    },
  });

  // A shared-code percent-off-collection promotion with a cap: the
  // other common shape, used by the list fixture.
  const collectionUpsert = {
    version: 1,
    title: "20% off new arrivals",
    title_localizations: {
      th: "ลด 20% สินค้าใหม่ สูงสุด ฿500",
      en: "20% off new arrivals, up to ฿500",
    },
    status: "active",
    type: "amount_off_products",
    class: "product",
    method: "code",
    value: {
      kind: "percent",
      percent: 20,
      fixed_satang: null,
      applies_on_each_item: false,
      max_discount_satang: 50000,
    },
    targets: {
      scope: "collections",
      product_skus: [],
      variant_skus: [],
      collection_refs: ["new-arrivals"],
      exclude_variant_skus: ["TEE-L-BLK"],
      exclude_on_sale: true,
    },
    conditions: {
      min_subtotal_satang: 100000,
      min_quantity: null,
      buys: null,
      tiers: null,
    },
    rewards: null,
    eligibility: {
      customers: "all",
      customer_refs: [],
      emails: [],
      phones: [],
      segment: null,
      signed_in_only: false,
    },
    combines_with: { product: false, order: false, shipping: true },
    uses_per_order_limit: null,
    starts_at: "2026-12-11T17:00:00Z",
    ends_at: "2026-12-12T16:59:59Z",
    caps: { total_uses: 5000, per_customer: 1, budget_satang: null },
    redemption_scope: "per_channel",
    offline_policy: "accept",
    campaign_id: "cmp_1212",
    priority: 0,
    code_set: { kind: "shared", shared_code: "NEW20" },
  };
  const resource = (
    up: Record<string, unknown>,
    extra: Record<string, unknown>,
  ) => {
    const { version, ...rest } = up;
    return {
      id: extra.id,
      external_id: extra.external_id,
      version: extra.external_id ? version : null,
      source: extra.source,
      ...rest,
      paused_locally: false,
      counts: extra.counts,
      created_at: extra.created_at,
      updated_at: extra.updated_at,
    };
  };
  out["discounts.list.json"] = json({
    data: [
      resource(collectionUpsert, {
        id: "dsc_4k1",
        external_id: null,
        source: "local",
        counts: { reserved: 2, redeemed: 41, codes: 1 },
        created_at: "2026-12-01T03:00:00Z",
        updated_at: "2026-12-10T03:00:00Z",
      }),
      resource(gwpUpsert, {
        id: "dsc_9f2",
        external_id: "prm_01JGWP",
        source: "connector:con_tonbab_8f3k2",
        counts: { reserved: 1, redeemed: 1, codes: 2 },
        created_at: "2026-12-25T05:00:00Z",
        updated_at: "2026-12-25T05:00:00Z",
      }),
    ],
    has_more: false,
    next_cursor: null,
  });

  // ── Codes: batch add, disable (burn), status ─────────────────
  out["discount-codes.post.request.json"] = json({
    codes: [
      {
        code: "NY-7KQ2M9TA",
        external_ref: "pcd_1",
        customer_ref: "cus_88",
        customer_email: "a@example.com",
        customer_phone: null,
        expires_at: "2027-01-01T16:59:59Z",
        max_uses: 1,
      },
      {
        code: "NY-XH3PRW8C",
        external_ref: "pcd_2",
        customer_ref: null,
        customer_email: null,
        customer_phone: "+66812345678",
        expires_at: "2027-01-01T16:59:59Z",
        max_uses: 1,
      },
      {
        code: "NY-7KQ2M9TA",
        external_ref: "pcd_3",
        customer_ref: null,
        customer_email: null,
        customer_phone: null,
        expires_at: null,
        max_uses: 1,
      },
      {
        code: "NY-4M8RT2WQ",
        external_ref: "pcd_4",
        customer_ref: null,
        customer_email: "b@example.com",
        customer_phone: null,
        expires_at: null,
        max_uses: 1,
      },
    ],
  });
  out["discount-codes.post.response.json"] = json({
    results: [
      {
        external_ref: "pcd_1",
        code: "NY-7KQ2M9TA",
        result: "created",
        id: "rc_a1",
      },
      {
        external_ref: "pcd_2",
        code: "NY-XH3PRW8C",
        result: "created",
        id: "rc_a2",
      },
      {
        external_ref: "pcd_3",
        code: "NY-7KQ2M9TA",
        result: "code_taken",
        error: {
          code: "code_taken",
          message: "Another code already uses this text.",
        },
      },
      {
        external_ref: "pcd_4",
        code: "NY-4M8RT2WQ",
        result: "exists",
        id: "rc_a0",
      },
    ],
  });
  out["discount-codes.disable.request.json"] = json({
    codes: [
      { external_ref: "pcd_1", reason: "used_elsewhere" },
      { external_ref: "pcd_2", reason: "used_elsewhere" },
      { code: "NY-ZZZZ9999", reason: "manual" },
      { external_ref: "pcd_4", reason: "expired" },
    ],
  });
  out["discount-codes.disable.response.json"] = json({
    results: [
      {
        external_ref: "pcd_1",
        code: "NY-7KQ2M9TA",
        result: "held_by_order",
        order_number: "KHP-2026-00123",
      },
      { external_ref: "pcd_2", code: "NY-XH3PRW8C", result: "disabled" },
      { external_ref: null, code: "NY-ZZZZ9999", result: "not_found" },
      {
        external_ref: "pcd_4",
        code: "NY-4M8RT2WQ",
        result: "already_disabled",
      },
    ],
  });
  out["discounts.status.request.json"] = json({ status: "paused" });
  out["discounts.status.response.json"] = json({
    id: "dsc_9f2",
    external_id: "prm_01JGWP",
    status: "paused",
    paused_locally: false,
    updated_at: "2026-12-26T02:00:00Z",
  });

  // ── Usage and the redemption feed ────────────────────────────
  out["discounts.usage.json"] = json({
    discount_id: "dsc_9f2",
    external_id: "prm_01JGWP",
    reserved: 1,
    redeemed: 1,
    released_30d: 1,
    discount_satang: 35000,
    orders: 2,
    by_code_status: { active: 0, used: 1, disabled: 1, expired: 0 },
    as_of: "2026-12-26T02:00:00Z",
  });
  const redemption = (o: Record<string, unknown>) => ({
    id: o.id,
    discount_id: "dsc_9f2",
    discount_external_id: "prm_01JGWP",
    code: o.code,
    code_external_ref: o.code_external_ref,
    order_id: o.order_id,
    order_number: o.order_number,
    status: o.status,
    amount_satang: o.amount_satang,
    customer: o.customer,
    channel: "online_store",
    central_status: o.central_status,
    updated_at: o.updated_at,
  });
  out["discount-redemptions.list.json"] = json({
    data: [
      redemption({
        id: "rdm_1",
        code: "NY-XH3PRW8C",
        code_external_ref: "pcd_2",
        order_id: "ord_Kc0aa",
        order_number: "KHP-2026-00120",
        status: "released",
        amount_satang: 0,
        customer: { email: "c@example.com", phone: "+66812345678" },
        central_status: "released",
        updated_at: "2026-12-25T09:00:00Z",
      }),
      redemption({
        id: "rdm_2",
        code: "NY-7KQ2M9TA",
        code_external_ref: "pcd_1",
        order_id: "ord_Gw7d2",
        order_number: "KHP-2026-00123",
        status: "redeemed",
        amount_satang: 35000,
        customer: { email: "a@example.com", phone: null },
        central_status: "committed",
        updated_at: "2026-12-25T10:12:00Z",
      }),
      redemption({
        id: "rdm_3",
        code: "NY-4M8RT2WQ",
        code_external_ref: "pcd_4",
        order_id: "ord_Hm3q1",
        order_number: "KHP-2026-00124",
        status: "reserved",
        amount_satang: 35000,
        customer: null,
        central_status: "pending",
        updated_at: "2026-12-25T11:30:00Z",
      }),
    ],
    has_more: false,
    next_cursor: null,
  });

  // ── Events (thin, signature v2) ──────────────────────────────
  const useData = {
    discount_id: "dsc_9f2",
    external_id: "prm_01JGWP",
    code: "NY-7KQ2M9TA",
    code_external_ref: "pcd_1",
    order_id: "ord_Gw7d2",
    order_number: "KHP-2026-00123",
    channel: "online_store",
  };
  const events: Array<[string, string, Record<string, unknown>, number]> = [
    [
      "reserved",
      "evt_D1r",
      {
        ...useData,
        central_status: "reserved",
        updated_at: "2026-12-25T10:05:00Z",
      },
      1798193100,
    ],
    [
      "redeemed",
      "evt_D2p",
      {
        ...useData,
        central_status: "committed",
        updated_at: "2026-12-25T10:12:00Z",
        amount_satang: 35000,
      },
      1798193520,
    ],
    [
      "released",
      "evt_D3x",
      {
        ...useData,
        code: "NY-XH3PRW8C",
        code_external_ref: "pcd_2",
        order_id: "ord_Kc0aa",
        order_number: "KHP-2026-00120",
        central_status: "released",
        updated_at: "2026-12-25T09:00:00Z",
        reason: "expired",
      },
      1798189200,
    ],
    [
      "updated",
      "evt_D4u",
      {
        discount_id: "dsc_9f2",
        external_id: "prm_01JGWP",
        status: "active",
        paused_locally: true,
        updated_at: "2026-12-26T01:00:00Z",
      },
      1798246800,
    ],
  ];
  for (const [name, id, data, t] of events) {
    const type = `discount.${name}`;
    const body = JSON.stringify({
      id,
      type,
      created_at: new Date(t * 1000).toISOString().replace(".000", ""),
      api_version: "2026-12-25",
      data,
    });
    const sig = createHmac("sha256", secret)
      .update(`${t}.${body}`)
      .digest("hex");
    out[`webhook.discount.${name}.body.json`] = body + "\n";
    out[`webhook.discount.${name}.headers.json`] = json({
      "Content-Type": "application/json",
      "Khaopad-Signature": `t=${t},v1=${sig}`,
      "X-Khaopad-Event": type,
      "X-Khaopad-Event-Id": id,
      "X-Khaopad-Delivery": "<uuid per attempt>",
      "X-Khaopad-Attempt": "1",
      _test: { secret, t, signed_string_prefix: `${t}.` },
    });
  }

  // ── Order with stacked discounts and a gift line ─────────────
  // Lines: 2 × 450.00 tee + 1 × 1,290.00 jacket + 1 × 350.00 gift.
  // GWP code takes the gift line to 0 (35,000). An automatic 10% off
  // order applies to the non-gift subtotal 219,000 → 21,900, split by
  // largest remainder. Free shipping takes the 50.00 shipping. VAT 7%
  // inclusive, one rounding at order level.
  const base = JSON.parse(
    readFileSync(dir + "orders.get.paid.json", "utf8"),
  ) as Record<string, unknown> & {
    shipping: Record<string, unknown>;
  };
  const goods = [
    {
      id: "oli_1",
      sku: "TEE-M-BLK",
      variant_id: "var_a1",
      title: "Sample tee — M / Black",
      quantity: 2,
      unit: 45000,
    },
    {
      id: "oli_2",
      sku: "JKT-L",
      variant_id: "var_b7",
      title: "Trail jacket — L",
      quantity: 1,
      unit: 129000,
    },
  ];
  const gift = {
    id: "oli_3",
    sku: "MINI-5ML",
    variant_id: "var_m5",
    title: "Mini 5 ml (free gift)",
    quantity: 1,
    unit: 35000,
  };
  const shippingSatang = 5000;
  const orderPct = 10;
  const goodsSubtotal = goods.reduce((s, l) => s + l.unit * l.quantity, 0);
  const orderDiscount = roundHalfUp(goodsSubtotal * orderPct, 100);
  const orderAlloc = hamilton(
    goods.map((l) => ({ id: l.id, amount: l.unit * l.quantity })),
    orderDiscount,
  );
  const giftDiscount = gift.unit * gift.quantity;
  const subtotal = goodsSubtotal + giftDiscount;
  const discount = giftDiscount + orderDiscount + shippingSatang;
  const total = subtotal - discount + shippingSatang;
  const vat = roundHalfUp(total * 7, 107);
  const lineTax = (net: number) => roundHalfUp(net * 7, 107);

  const lines = [
    ...goods.map((l) => {
      const sub = l.unit * l.quantity;
      const alloc = orderAlloc.get(l.id) ?? 0;
      return {
        id: l.id,
        sku: l.sku,
        variant_id: l.variant_id,
        title: l.title,
        quantity: l.quantity,
        unit_price_satang: l.unit,
        line_subtotal_satang: sub,
        discount_allocated_satang: alloc,
        discount_allocations: [
          { order_discount_id: "odc_2", amount_satang: alloc },
        ],
        is_gift: false,
        line_tax_satang: lineTax(sub - alloc),
        taxable: true,
        requires_shipping: true,
      };
    }),
    {
      id: gift.id,
      sku: gift.sku,
      variant_id: gift.variant_id,
      title: gift.title,
      quantity: gift.quantity,
      unit_price_satang: gift.unit,
      line_subtotal_satang: giftDiscount,
      discount_allocated_satang: giftDiscount,
      discount_allocations: [
        { order_discount_id: "odc_1", amount_satang: giftDiscount },
      ],
      is_gift: true,
      line_tax_satang: 0,
      taxable: true,
      requires_shipping: true,
    },
  ];
  const linesTax = lines.reduce((s, l) => s + l.line_tax_satang, 0);
  const stacked = {
    ...base,
    id: "ord_Gw7d2",
    order_number: "KHP-2026-00123",
    email: "a@example.com",
    amounts: {
      subtotal_satang: subtotal,
      discount_satang: discount,
      shipping_satang: shippingSatang,
      shipping_discount_satang: shippingSatang,
      tax_satang: 0,
      tax_included_satang: vat,
      total_satang: total,
      refunded_satang: 0,
      net_paid_satang: total,
      paid_satang: total,
      unapplied_satang: 0,
      cod_fee_satang: 0,
    },
    discount: { code: "NY-7KQ2M9TA", kind: "gift_with_purchase", value: null },
    discounts: [
      {
        id: "odc_1",
        discount_id: "dsc_9f2",
        external_id: "prm_01JGWP",
        code: "NY-7KQ2M9TA",
        code_external_ref: "pcd_1",
        title: "Free mini with ฿1,500",
        type: "gift_with_purchase",
        class: "product",
        value: null,
        amount_satang: giftDiscount,
        campaign_id: "cmp_newyear",
      },
      {
        id: "odc_2",
        discount_id: "dsc_auto10",
        external_id: null,
        code: null,
        code_external_ref: null,
        title: "10% off everything",
        type: "amount_off_order",
        class: "order",
        value: {
          kind: "percent",
          percent: orderPct,
          fixed_satang: null,
          applies_on_each_item: false,
          max_discount_satang: null,
        },
        amount_satang: orderDiscount,
        campaign_id: null,
      },
      {
        id: "odc_3",
        discount_id: "dsc_ship",
        external_id: null,
        code: null,
        code_external_ref: null,
        title: "Free shipping over ฿1,000",
        type: "free_shipping",
        class: "shipping",
        value: null,
        amount_satang: shippingSatang,
        campaign_id: null,
      },
    ],
    lines,
    tax_lines: [
      { name: "VAT", rate_bps: 700, amount_satang: vat, inclusive: true },
    ],
    shipping: {
      ...base.shipping,
      amount_satang: shippingSatang,
      discount_satang: shippingSatang,
      tax_satang: vat - linesTax,
    },
    created_at: "2026-12-25T10:05:00Z",
    updated_at: "2026-12-25T10:12:00Z",
    paid_at: "2026-12-25T10:12:00Z",
    payment: {
      provider: "beam",
      charge_id: "chg_test_91a2",
      method: "promptpay",
      paid_at: "2026-12-25T10:12:00Z",
    },
    payments: [
      {
        id: "ptx_Gw7d2a",
        kind: "charge",
        provider: "beam",
        method: "promptpay",
        status: "succeeded",
        amount_satang: total,
        currency: "THB",
        fee_satang: null,
        provider_charge_id: "chg_test_91a2",
        reference: "KHP-2026-00123",
        settlement_ref: null,
        captured_at: "2026-12-25T10:12:00Z",
        created_at: "2026-12-25T10:05:00Z",
        resolved_at: null,
      },
    ],
  };
  out["orders.get.stacked-discounts-gwp.json"] = json(stacked);

  // ── §7 central reservation: the calls Tonbab serves ──────────
  // Bodies are the exact bytes Khao Pad sends (one line, key order
  // fixed); the signature is v2 over `<t>.<body>` with the connector's
  // webhook signing secret.
  const connectorId = "con_tonbab01";
  const orderRef = "ord_Gw7d2a";
  const cartRef = "cart_Hq3m";
  const code = "NY-7KQ2M9TA";
  const central: Array<
    [string, string, Record<string, unknown>, string, number]
  > = [
    [
      "reserve",
      "/api/v1/promotions/codes/reserve",
      {
        code,
        channel_store_id: "cs_khaopad_main",
        order_ref: orderRef,
        customer: { email: "nida@example.com", phone: "+66812345678" },
        amount_satang: 20000,
        ttl_seconds: 172800,
      },
      // Stable per cart and code: a resubmit replays the reservation.
      `khaopad:${connectorId}:cart:${cartRef}:${code}`,
      1798250000,
    ],
    [
      "commit",
      "/api/v1/promotions/reservations/rsv_8KQ2/commit",
      { order_ref: orderRef, amount_satang: 20000 },
      `khaopad:${connectorId}:${orderRef}:${code}:commit`,
      1798250600,
    ],
    [
      "release",
      "/api/v1/promotions/reservations/rsv_8KQ2/release",
      { order_ref: orderRef, reason: "expired" },
      `khaopad:${connectorId}:${orderRef}:${code}:release`,
      1798423000,
    ],
    [
      // After a reserve that timed out: release by order_ref (no id).
      "release_ref",
      "/api/v1/promotions/codes/release",
      { code, order_ref: orderRef, reason: "aborted" },
      `khaopad:${connectorId}:cart:${cartRef}:${code}:release`,
      1798250700,
    ],
  ];
  for (const [name, path, body, idem, t] of central) {
    const raw = JSON.stringify(body);
    const sig = createHmac("sha256", secret)
      .update(`${t}.${raw}`)
      .digest("hex");
    out[`central-reserve.${name}.request.json`] = raw + "\n";
    out[`central-reserve.${name}.headers.json`] = json({
      _method: "POST",
      _path: path,
      "Content-Type": "application/json",
      Authorization: "Bearer <TONBAB_PROMOTIONS_TOKEN>",
      "Idempotency-Key": idem,
      "Khaopad-Signature": `t=${t},v1=${sig}`,
      "User-Agent": "Khaopad-Promotions/1",
      _test: { secret, t, signed_string_prefix: `${t}.` },
    });
  }
  out["central-reserve.reserve.response.json"] = json({
    reservation_id: "rsv_8KQ2",
    expires_at: "2026-12-27T10:13:20Z",
  });
  out["central-reserve.reserve.code_used.response.json"] = json({
    error: { code: "code_used", message: "This code was redeemed at POS-01." },
  });
  out["central-reserve.reserve.code_reserved.response.json"] = json({
    error: {
      code: "code_reserved",
      message: "This code is held by an order in progress.",
    },
  });
  out["central-reserve.commit.response.json"] = json({
    reservation_id: "rsv_8KQ2",
    status: "committed",
  });
  out["central-reserve.commit.already.response.json"] = json({
    error: { code: "already_committed", message: "Already committed." },
  });
  out["central-reserve.commit.expired.response.json"] = json({
    error: {
      code: "reservation_expired",
      message: "The reservation lapsed before commit.",
    },
  });
  out["central-reserve.release_ref.response.json"] = json({
    released: 1,
  });
  out["central-reserve.release.response.json"] = json({
    reservation_id: "rsv_8KQ2",
    status: "released",
  });
  return out;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const files = buildPromotionFixtures();
  for (const [name, body] of Object.entries(files))
    writeFileSync(FIXTURES_DIR + name, body);
  console.log(`wrote ${Object.keys(files).length} fixtures`);
}
