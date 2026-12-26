import { describe, expect, it } from "vitest";
import { validatePromotionUpsert } from "$lib/server/connectors/promotions-contract";
import { buildPromotionBody, csvCell, generateCodes } from "./promotion-form";

function fd(fields: Record<string, string>): FormData {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
}

describe("admin promotion form → contract body", () => {
  const cases: Record<string, Record<string, string>> = {
    amount_off_products: {
      type: "amount_off_products",
      title: "20% off tees",
      title_th: "เสื้อลด 20%",
      method: "automatic",
      value_kind: "percent",
      value_percent: "20",
      max_discount_baht: "500",
      target_scope: "variants",
      target_skus: "TEE-M, TEE-L\nTEE-XL",
      exclude_on_sale: "on",
      combines_order: "on",
    },
    amount_off_order: {
      type: "amount_off_order",
      title: "฿100 off",
      method: "code",
      code_kind: "shared",
      shared_code: "save100",
      value_kind: "fixed",
      value_baht: "100",
      min_subtotal_baht: "1000",
    },
    buy_x_get_y: {
      type: "buy_x_get_y",
      title: "Buy 2 get 1",
      method: "automatic",
      buy_scope: "collections",
      buy_collection: "tees",
      buy_quantity: "2",
      get_scope: "collections",
      get_collection: "tees",
      get_quantity: "1",
      get_percent: "100",
      uses_per_order: "2",
    },
    gift_with_purchase: {
      type: "gift_with_purchase",
      title: "Free mini over ฿1,500",
      method: "code",
      code_kind: "unique",
      code_max_uses: "1",
      code_expiry_days: "7",
      code_bind: "email",
      gift_sku: "MINI-5ML",
      gift_quantity: "1",
      min_subtotal_baht: "1500",
    },
    free_gift: {
      type: "free_gift",
      title: "Free tote",
      method: "automatic",
      gift_sku: "TOTE",
    },
    free_shipping: {
      type: "free_shipping",
      title: "Free shipping",
      method: "automatic",
      max_shipping_baht: "100",
      min_subtotal_baht: "990",
      combines_product: "on",
      combines_order: "on",
    },
    spend_tiers: {
      type: "spend_tiers",
      title: "Spend more",
      method: "automatic",
      tier1_min_baht: "1000",
      tier1_off_baht: "50",
      tier2_min_baht: "2000",
      tier2_off_baht: "150",
    },
  };
  for (const [type, fields] of Object.entries(cases)) {
    it(`${type}: builds a body the contract validator accepts`, () => {
      const r = buildPromotionBody(fd(fields));
      expect(r.ok, r.ok ? "" : r.error).toBe(true);
      if (!r.ok) return;
      expect(validatePromotionUpsert(r.body)).toEqual({ ok: true });
      expect(r.body.type).toBe(type);
    });
  }

  it("maps the fields as typed", () => {
    const r = buildPromotionBody(fd(cases.amount_off_products));
    expect(r.ok && r.body).toMatchObject({
      title_localizations: { en: "20% off tees", th: "เสื้อลด 20%" },
      value: { kind: "percent", percent: 20, max_discount_satang: 50000 },
      targets: {
        scope: "variants",
        variant_skus: ["TEE-M", "TEE-L", "TEE-XL"],
        exclude_on_sale: true,
      },
      combines_with: { product: false, order: true, shipping: false },
    });
    const code = buildPromotionBody(fd(cases.amount_off_order));
    expect(code.ok && code.body.code_set).toEqual({
      kind: "shared",
      shared_code: "SAVE100",
    });
    const personal = buildPromotionBody(fd(cases.gift_with_purchase));
    expect(personal.ok && personal.body.code_set).toEqual({
      kind: "unique",
      unique: {
        max_uses_per_code: 1,
        expiry: { mode: "relative", days_from_issue: 7 },
        bind: "email",
      },
    });
  });

  it("accepts a Thai title alone (no English title required)", () => {
    const { title: _en, ...rest } = cases.amount_off_order;
    void _en;
    const r = buildPromotionBody(fd({ ...rest, title_th: "ลด 100 บาท" }));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.body.title).toBe("ลด 100 บาท");
    expect(r.body.title_localizations).toEqual({ th: "ลด 100 บาท" });
    expect(validatePromotionUpsert(r.body)).toEqual({ ok: true });
  });

  it("refuses what the form can see is wrong", () => {
    const bad = (f: Record<string, string>) => {
      const r = buildPromotionBody(fd(f));
      return r.ok ? null : r.error;
    };
    expect(bad({ type: "nope", title: "x" })).toMatch(/type/);
    expect(bad({ type: "amount_off_order", title: "" })).toMatch(/title/);
    expect(bad({ ...cases.amount_off_order, min_quantity: "2" })).toMatch(
      /not both/,
    );
    expect(bad({ ...cases.amount_off_products, value_percent: "150" })).toMatch(
      /Percent/,
    );
    expect(bad({ ...cases.spend_tiers, tier1_off_baht: "" })).toMatch(/Tier 1/);
  });

  it("dates are Bangkok wall-clock times", () => {
    const r = buildPromotionBody(
      fd({
        ...cases.free_gift,
        starts_at: "2027-01-01T00:00",
        ends_at: "2027-01-31T23:59",
      }),
    );
    expect(r.ok && [r.body.starts_at, r.body.ends_at]).toEqual([
      "2026-12-31T17:00:00.000Z",
      "2027-01-31T16:59:00.000Z",
    ]);
  });
});

describe("codes and CSV", () => {
  it("generates unique, readable codes in the contract's alphabet", () => {
    const codes = generateCodes("ny 2027!", 300);
    expect(new Set(codes).size).toBe(300);
    for (const c of codes) expect(c).toMatch(/^NY2027-[A-HJ-NP-Z2-9]{8}$/);
  });
  it("escapes and neutralises CSV cells", () => {
    expect(csvCell("a,b")).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell("=HYPERLINK(1)")).toBe("'=HYPERLINK(1)");
    expect(csvCell(null)).toBe("");
    expect(csvCell(3)).toBe("3");
  });
});
