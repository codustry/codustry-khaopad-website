/**
 * Promotions v2 contract: the shared fixtures validate against the
 * shapes in promotions-contract.ts, their money adds up, the webhook
 * signatures verify, and the generator reproduces them byte for byte.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  buildPromotionFixtures,
  FIXTURES_DIR,
} from "../../../../contracts/connectors/gen-promotions";
import {
  checkOrderDiscountInvariants,
  classForType,
  DISCOUNT_EVENTS,
  DISCOUNT_SCOPES,
  MAX_CODES_PER_BATCH,
  PROMOTION_CODE_RE,
  validateCodeAddRequest,
  validateCodeDisableRequest,
  validateDiscountEvent,
  validatePromotionStatusRequest,
  validatePromotionUpsert,
  validateRedemption,
  type PromotionUpsert,
} from "./promotions-contract";
import { signatureHeaderV2, verifySignatureV2 } from "../webhooks/signature";

const raw = (name: string) => readFileSync(FIXTURES_DIR + name, "utf8");
const fixture = <T = Record<string, unknown>>(name: string) =>
  JSON.parse(raw(name)) as T;

const expectValid = (r: { ok: boolean; errors?: string[] }) =>
  expect(r.ok ? [] : (r as { errors: string[] }).errors).toEqual([]);
const expectInvalid = (r: { ok: boolean; errors?: string[] }, hint: string) => {
  expect(r.ok).toBe(false);
  expect((r as { errors: string[] }).errors.join("\n")).toContain(hint);
};

describe("generator", () => {
  it("reproduces every committed promotions fixture byte for byte", () => {
    const built = buildPromotionFixtures();
    expect(Object.keys(built).length).toBeGreaterThanOrEqual(20);
    for (const [name, body] of Object.entries(built)) {
      expect(raw(name), name).toBe(body);
    }
  });
});

describe("constants", () => {
  it("names the new scopes and events", () => {
    expect(DISCOUNT_SCOPES).toEqual(["discounts:read", "discounts:write"]);
    expect(DISCOUNT_EVENTS).toEqual([
      "discount.reserved",
      "discount.redeemed",
      "discount.released",
      "discount.updated",
    ]);
  });

  it("derives the class from the type", () => {
    expect(classForType("amount_off_products")).toBe("product");
    expect(classForType("buy_x_get_y")).toBe("product");
    expect(classForType("gift_with_purchase")).toBe("product");
    expect(classForType("free_gift")).toBe("product");
    expect(classForType("amount_off_order")).toBe("order");
    expect(classForType("spend_tiers")).toBe("order");
    expect(classForType("spend_tiers", true)).toBe("product");
    expect(classForType("free_shipping")).toBe("shipping");
  });

  it("code rule: 4–32 upper-case, single hyphens between groups", () => {
    for (const ok of ["XMAS", "NY-7KQ2M9TA", "A1-B2-C3", "X".repeat(32)])
      expect(PROMOTION_CODE_RE.test(ok), ok).toBe(true);
    for (const bad of [
      "ABC",
      "xmas10",
      "NY--7KQ",
      "-NY7K",
      "NY7K-",
      "NY_7K",
      "X".repeat(33),
      "ส่วนลด10",
    ])
      expect(PROMOTION_CODE_RE.test(bad), bad).toBe(false);
  });
});

describe("promotion upsert", () => {
  const gwp = fixture<PromotionUpsert>("discounts.put.request.json");

  it("the fixture is valid", () => {
    expectValid(validatePromotionUpsert(gwp));
  });

  it("every promotion in the list fixture is a valid upsert body once version is restored", () => {
    const list = fixture<{ data: Record<string, unknown>[] }>(
      "discounts.list.json",
    );
    for (const d of list.data) {
      const {
        id: _id,
        external_id: _e,
        source: _s,
        paused_locally: _p,
        counts: _c,
        created_at: _ca,
        updated_at: _u,
        version,
        ...rest
      } = d;
      expectValid(validatePromotionUpsert({ ...rest, version: version ?? 1 }));
    }
  });

  it("response fixtures have the documented keys", () => {
    expect(Object.keys(fixture("discounts.put.response.json")).sort()).toEqual(
      ["applied", "external_id", "id", "status", "version", "warnings"].sort(),
    );
    const stale = fixture("discounts.put.stale.response.json");
    expect(stale.applied).toBe(false);
    expect(stale.reason).toBe("stale_version");
    const err = fixture<{
      error: { code: string; details: { features: unknown[] } };
    }>("discounts.put.unsupported.response.json");
    expect(err.error.code).toBe("unsupported_feature");
    expect(err.error.details.features.length).toBeGreaterThan(0);
  });

  it("rejects the common mistakes", () => {
    const base = structuredClone(gwp) as unknown as Record<string, unknown>;
    const mutate = (f: (b: Record<string, unknown>) => void) => {
      const b = structuredClone(base);
      f(b);
      return validatePromotionUpsert(b);
    };
    expectInvalid(
      mutate((b) => (b.version = 0)),
      "version",
    );
    expectInvalid(
      mutate((b) => (b.type = "bogo")),
      "type",
    );
    expectInvalid(
      mutate((b) => (b.class = "order")),
      "class",
    );
    expectInvalid(
      mutate(
        (b) => ((b.conditions as Record<string, unknown>).min_quantity = 2),
      ),
      "not both",
    );
    expectInvalid(
      mutate((b) => (b.code_set = null)),
      "code_set",
    );
    expectInvalid(
      mutate((b) => (b.method = "automatic")),
      "code_set",
    );
    expectInvalid(
      mutate((b) => (b.channels = [])),
      "unknown key",
    );
    expectInvalid(
      mutate((b) => (b.ends_at = "2026-12-01T00:00:00Z")),
      "after starts_at",
    );
    expectInvalid(
      mutate(
        (b) =>
          (b.eligibility = { customers: "listed", phones: ["0812345678"] }),
      ),
      "eligibility.phones[0]",
    );
    expectInvalid(
      mutate(
        (b) => (b.eligibility = { customers: "listed", emails: ["A@x.co"] }),
      ),
      "lower-case",
    );
    expectInvalid(
      mutate((b) => (b.code_set = { kind: "shared", shared_code: "xmas" })),
      "shared_code",
    );
  });

  it("checks value, targets, BXGY and tiers by type", () => {
    const amountOff = {
      version: 1,
      title: "t",
      status: "active",
      type: "amount_off_products",
      method: "automatic",
      value: { kind: "percent", percent: 120 },
      targets: { scope: "products" },
    };
    const r = validatePromotionUpsert(amountOff);
    expectInvalid(r, "value.percent");
    expectInvalid(r, "targets.product_skus");
    expectValid(
      validatePromotionUpsert({
        ...amountOff,
        value: { kind: "percent", percent: 12.5, max_discount_satang: 50000 },
        targets: { scope: "products", product_skus: ["TEE"] },
      }),
    );
    expectInvalid(
      validatePromotionUpsert({
        ...amountOff,
        value: { kind: "percent", percent: 12.345 },
        targets: { scope: "all" },
      }),
      "2 decimals",
    );
    expectInvalid(
      validatePromotionUpsert({
        ...amountOff,
        value: { kind: "fixed", fixed_satang: 5000, max_discount_satang: 100 },
        targets: { scope: "all" },
      }),
      "only applies to kind=percent",
    );

    const bxgy = {
      version: 1,
      title: "Buy 2 get 1",
      status: "active",
      type: "buy_x_get_y",
      method: "automatic",
      conditions: { buys: { items: { scope: "all" }, quantity: 2 } },
      rewards: { items: { scope: "all" }, quantity: 1, percent: 100 },
      uses_per_order_limit: 2,
    };
    expectValid(validatePromotionUpsert(bxgy));
    expectInvalid(
      validatePromotionUpsert({
        ...bxgy,
        conditions: {
          buys: { items: { scope: "all" }, quantity: 2, amount_satang: 100 },
        },
      }),
      "exactly one",
    );
    expectInvalid(
      validatePromotionUpsert({ ...bxgy, conditions: null }),
      "conditions.buys",
    );

    const tiers = {
      version: 1,
      title: "Spend more save more",
      status: "active",
      type: "spend_tiers",
      method: "automatic",
      conditions: {
        tiers: [
          {
            min_subtotal_satang: 100000,
            value: { kind: "fixed", fixed_satang: 10000 },
          },
          {
            min_subtotal_satang: 200000,
            value: { kind: "percent", percent: 10 },
          },
        ],
      },
    };
    expectValid(validatePromotionUpsert(tiers));
    expectInvalid(
      validatePromotionUpsert({
        ...tiers,
        conditions: { tiers: [...tiers.conditions.tiers].reverse() },
      }),
      "ascending",
    );

    expectValid(
      validatePromotionUpsert({
        version: 1,
        title: "Free shipping",
        status: "active",
        type: "free_shipping",
        method: "automatic",
        max_shipping_satang: 10000,
        destinations: { countries: ["TH"], postcodes: ["10110"] },
        conditions: { min_subtotal_satang: 100000 },
        combines_with: { product: true, order: true, shipping: false },
      }),
    );
    expectInvalid(
      validatePromotionUpsert({
        version: 1,
        title: "Gift",
        status: "active",
        type: "free_gift",
        method: "code",
        code_set: { kind: "unique" },
        conditions: { min_subtotal_satang: 1 },
        rewards: {
          gift_variant_sku: "MINI",
          quantity: 1,
          auto_add: true,
          when_out_of_stock: "skip",
        },
      }),
      "free_gift has no conditions",
    );
  });
});

describe("codes", () => {
  it("batch add request and response fixtures", () => {
    const req = fixture<{ codes: Record<string, unknown>[] }>(
      "discount-codes.post.request.json",
    );
    expectValid(validateCodeAddRequest(req));
    const res = fixture<{ results: Record<string, unknown>[] }>(
      "discount-codes.post.response.json",
    );
    // One result per item, in request order, keyed by external_ref.
    expect(res.results.map((r) => r.external_ref)).toEqual(
      req.codes.map((c) => c.external_ref),
    );
    for (const r of res.results) {
      expect(["created", "exists", "code_taken", "invalid"]).toContain(
        r.result,
      );
      if (r.result === "created" || r.result === "exists")
        expect(typeof r.id).toBe("string");
      else expect(r.error).toBeTruthy();
    }
  });

  it("caps a batch at 500 and checks binding formats", () => {
    const item = { code: "NY-AAAA2222", external_ref: "x" };
    expectValid(
      validateCodeAddRequest({
        codes: Array.from({ length: MAX_CODES_PER_BATCH }, () => item),
      }),
    );
    expectInvalid(
      validateCodeAddRequest({
        codes: Array.from({ length: MAX_CODES_PER_BATCH + 1 }, () => item),
      }),
      "at most 500",
    );
    expectInvalid(
      validateCodeAddRequest({
        codes: [{ ...item, customer_phone: "0812345678" }],
      }),
      "E.164",
    );
    expectInvalid(
      validateCodeAddRequest({ codes: [{ ...item, max_uses: 0 }] }),
      "max_uses",
    );
    expectInvalid(validateCodeAddRequest({ codes: [] }), "non-empty");
  });

  it("disable request and response fixtures", () => {
    const req = fixture<{ codes: Record<string, unknown>[] }>(
      "discount-codes.disable.request.json",
    );
    expectValid(validateCodeDisableRequest(req));
    const res = fixture<{ results: Record<string, unknown>[] }>(
      "discount-codes.disable.response.json",
    );
    expect(res.results).toHaveLength(req.codes.length);
    const held = res.results.find((r) => r.result === "held_by_order");
    expect(held?.order_number).toMatch(/^KHP-/);
    expectInvalid(
      validateCodeDisableRequest({ codes: [{ reason: "manual" }] }),
      "needs external_ref or code",
    );
  });

  it("status request and response fixtures", () => {
    expectValid(
      validatePromotionStatusRequest(fixture("discounts.status.request.json")),
    );
    expectInvalid(
      validatePromotionStatusRequest({ status: "ended" }),
      "status",
    );
    const res = fixture("discounts.status.response.json");
    expect(Object.keys(res).sort()).toEqual(
      ["external_id", "id", "paused_locally", "status", "updated_at"].sort(),
    );
  });
});

describe("usage and redemption feed", () => {
  it("usage fixture is whole satang and counts", () => {
    const u = fixture<Record<string, unknown>>("discounts.usage.json");
    for (const k of [
      "reserved",
      "redeemed",
      "released_30d",
      "discount_satang",
      "orders",
    ])
      expect(Number.isSafeInteger(u[k]), k).toBe(true);
    expect(Object.keys(u.by_code_status as object).sort()).toEqual(
      ["active", "disabled", "expired", "used"].sort(),
    );
  });

  it("every redemption in the feed fixture is valid, oldest first", () => {
    const feed = fixture<{
      data: Array<{ updated_at: string }>;
      has_more: boolean;
      next_cursor: string | null;
    }>("discount-redemptions.list.json");
    for (const r of feed.data) expectValid(validateRedemption(r));
    const times = feed.data.map((r) => r.updated_at);
    expect([...times].sort()).toEqual(times);
    expect(feed.has_more).toBe(false);
    expect(feed.next_cursor).toBeNull();
  });
});

describe("discount events", () => {
  for (const name of ["reserved", "redeemed", "released", "updated"]) {
    it(`discount.${name}: valid body and a signature that verifies`, async () => {
      const body = raw(`webhook.discount.${name}.body.json`).replace(/\n$/, "");
      expectValid(validateDiscountEvent(JSON.parse(body)));
      const h = fixture<{
        "Khaopad-Signature": string;
        "X-Khaopad-Event": string;
        _test: { secret: string; t: number };
      }>(`webhook.discount.${name}.headers.json`);
      expect(h["X-Khaopad-Event"]).toBe(`discount.${name}`);
      expect(await signatureHeaderV2(h._test.secret, body, h._test.t)).toBe(
        h["Khaopad-Signature"],
      );
      expect(
        (
          await verifySignatureV2(
            h._test.secret,
            body,
            h["Khaopad-Signature"],
            {
              now: h._test.t,
            },
          )
        ).ok,
      ).toBe(true);
    });
  }

  it("rejects fields on the wrong event", () => {
    const body = JSON.parse(
      raw("webhook.discount.reserved.body.json"),
    ) as Record<string, Record<string, unknown>>;
    body.data.amount_satang = 1;
    expectInvalid(validateDiscountEvent(body), "only on discount.redeemed");
  });
});

describe("order payload: stacked discounts and a gift line", () => {
  const order = fixture<Record<string, unknown>>(
    "orders.get.stacked-discounts-gwp.json",
  );

  it("satisfies every money invariant", () => {
    expectValid(checkOrderDiscountInvariants(order));
  });

  it("is a strict superset of the v1 order shape", () => {
    const v1 = fixture<Record<string, unknown>>("orders.get.paid.json");
    for (const k of Object.keys(v1)) expect(order, k).toHaveProperty(k);
    const v1Line = (v1.lines as Record<string, unknown>[])[0];
    for (const line of order.lines as Record<string, unknown>[]) {
      for (const k of Object.keys(v1Line)) expect(line, k).toHaveProperty(k);
    }
    const amounts = order.amounts as Record<string, number>;
    for (const k of Object.keys(v1.amounts as object))
      expect(amounts, k).toHaveProperty(k);
  });

  it("VAT is one order-level rounding, split across lines and shipping", () => {
    const amounts = order.amounts as Record<string, number>;
    expect(amounts.tax_included_satang).toBe(
      Math.round((amounts.total_satang * 7) / 107),
    );
    const lines = order.lines as Array<{ line_tax_satang: number }>;
    const shipping = order.shipping as { tax_satang: number };
    expect(
      lines.reduce((s, l) => s + l.line_tax_satang, 0) + shipping.tax_satang,
    ).toBe(amounts.tax_included_satang);
  });

  it("catches a broken allocation", () => {
    const bad = structuredClone(order) as {
      lines: Array<{ discount_allocated_satang: number }>;
    };
    bad.lines[0].discount_allocated_satang += 1;
    expect(checkOrderDiscountInvariants(bad).ok).toBe(false);
  });
});
