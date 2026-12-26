import { describe, expect, it } from "vitest";
import {
  parseSimpleCodeEdit,
  simpleCodeChanged,
  type SimpleCodeStored,
} from "./discount-edit";
import {
  isoToWallClock,
  promotionTitle,
  promotionValue,
  wallClockToIso,
} from "./promotion-form";

function fd(fields: Record<string, string>): FormData {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
}

describe("parseSimpleCodeEdit", () => {
  it("maps a percent code with an end date in Bangkok time", () => {
    const r = parseSimpleCodeEdit(
      fd({
        value_percent: "10",
        ends_at: "2027-01-31T23:59",
        max_redemptions: "100",
        max_per_customer: "",
        min_order_baht: "500",
        description: " New year ",
      }),
      "percent",
    );
    expect(r).toEqual({
      ok: true,
      patch: {
        valuePercent: 10,
        startsAt: null,
        endsAt: "2027-01-31T16:59:00.000Z",
        maxRedemptions: 100,
        maxPerCustomer: null,
        minOrderSatang: 50000,
        description: "New year",
      },
    });
  });

  it("maps a fixed code and clears blank limits", () => {
    const r = parseSimpleCodeEdit(fd({ value_baht: "150.50" }), "fixed_satang");
    expect(r.ok && r.patch.valueSatang).toBe(15050);
    expect(r.ok && r.patch.maxRedemptions).toBeNull();
  });

  it("leaves the value alone for free shipping", () => {
    const r = parseSimpleCodeEdit(fd({}), "free_shipping");
    expect(r.ok && "valuePercent" in r.patch).toBe(false);
    expect(r.ok && "valueSatang" in r.patch).toBe(false);
  });

  it("names the first problem", () => {
    const err = (f: Record<string, string>, kind = "percent" as const) => {
      const r = parseSimpleCodeEdit(fd(f), kind);
      return r.ok ? null : r.error;
    };
    expect(err({ value_percent: "0" })).toBe("value_percent");
    expect(err({ value_percent: "150" })).toBe("value_percent");
    expect(
      parseSimpleCodeEdit(fd({ value_baht: "-1" }), "fixed_satang"),
    ).toEqual({
      ok: false,
      error: "value_baht",
    });
    expect(err({ value_percent: "5", ends_at: "tomorrow" })).toBe("date");
    expect(
      err({
        value_percent: "5",
        starts_at: "2027-02-01T00:00",
        ends_at: "2027-01-01T00:00",
      }),
    ).toBe("date_order");
    expect(err({ value_percent: "5", max_redemptions: "1.5" })).toBe("limit");
    expect(err({ value_percent: "5", min_order_baht: "abc" })).toBe(
      "min_order",
    );
  });
});

describe("promotion helpers", () => {
  it("round-trips Bangkok wall-clock time", () => {
    expect(wallClockToIso("2027-01-01T00:00")).toBe("2026-12-31T17:00:00.000Z");
    expect(wallClockToIso("nope")).toBeNull();
    expect(isoToWallClock("2026-12-31T17:00:00.000Z")).toBe("2027-01-01T00:00");
    expect(isoToWallClock(null)).toBe("");
  });

  it("picks the promotion title in the admin's locale", () => {
    const json = JSON.stringify({ en: "Year-end 10% off", th: "ลดส่งท้ายปี 10%" });
    expect(promotionTitle("Year-end 10% off", json, "th")).toBe("ลดส่งท้ายปี 10%");
    expect(promotionTitle("Year-end 10% off", json, "en")).toBe(
      "Year-end 10% off",
    );
    expect(promotionTitle("Only", null, "th")).toBe("Only");
    expect(promotionTitle("Only", "{bad", "th")).toBe("Only");
  });

  it("summarises a v2 value", () => {
    expect(promotionValue('{"kind":"percent","percent":15}')).toEqual({
      percent: 15,
      satang: null,
    });
    expect(promotionValue('{"kind":"fixed","fixed_satang":10000}')).toEqual({
      percent: null,
      satang: 10000,
    });
    expect(promotionValue(null)).toBeNull();
    expect(promotionValue('{"tiers":[]}')).toBeNull();
    expect(promotionValue('{"kind":"percent","percent":0}')).toBeNull();
  });
});

describe("parseSimpleCodeEdit: an untouched form keeps stored values", () => {
  const stored: SimpleCodeStored = {
    valuePercent: 12.5,
    valueSatang: null,
    startsAt: "2026-04-13T03:00:42.123Z",
    endsAt: "2026-04-20T16:59:59.999Z",
    maxRedemptions: 0,
    maxPerCustomer: 0,
    minOrderSatang: 0,
    description: "  Songkran  ",
  };
  /** What the edit page prefills from `stored` (see +page.server.ts). */
  const prefilled = (s: SimpleCodeStored): Record<string, string> => ({
    value_percent: s.valuePercent != null ? String(s.valuePercent) : "",
    value_baht: s.valueSatang != null ? (s.valueSatang / 100).toFixed(2) : "",
    starts_at: isoToWallClock(s.startsAt),
    ends_at: isoToWallClock(s.endsAt),
    max_redemptions: s.maxRedemptions != null ? String(s.maxRedemptions) : "",
    max_per_customer: s.maxPerCustomer != null ? String(s.maxPerCustomer) : "",
    min_order_baht:
      s.minOrderSatang != null ? (s.minOrderSatang / 100).toFixed(2) : "",
    description: s.description ?? "",
  });

  it("round-trips every field exactly, so nothing is written", () => {
    const r = parseSimpleCodeEdit(fd(prefilled(stored)), "percent", stored);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.patch).toEqual({
      valuePercent: 12.5,
      startsAt: "2026-04-13T03:00:42.123Z",
      endsAt: "2026-04-20T16:59:59.999Z",
      maxRedemptions: 0,
      maxPerCustomer: 0,
      minOrderSatang: 0,
      description: "  Songkran  ",
    });
    expect(simpleCodeChanged({ ...stored, active: true }, r.patch, true)).toBe(
      false,
    );
    expect(simpleCodeChanged({ ...stored, active: true }, r.patch, false)).toBe(
      true,
    );
  });

  it("keeps the seconds of an unchanged date, re-reads a changed one", () => {
    const f = prefilled(stored);
    f.ends_at = "2026-04-21T23:59";
    const r = parseSimpleCodeEdit(fd(f), "percent", stored);
    expect(r.ok && r.patch.startsAt).toBe("2026-04-13T03:00:42.123Z");
    expect(r.ok && r.patch.endsAt).toBe("2026-04-21T16:59:00.000Z");
  });

  it("keeps a limit of 0 as 0 (no more uses), not null (no limit)", () => {
    const r = parseSimpleCodeEdit(fd(prefilled(stored)), "percent", stored);
    expect(r.ok && r.patch.maxRedemptions).toBe(0);
    expect(r.ok && r.patch.maxPerCustomer).toBe(0);
    // Cleared on purpose: no limit.
    const f = prefilled(stored);
    f.max_redemptions = "";
    const cleared = parseSimpleCodeEdit(fd(f), "percent", stored);
    expect(cleared.ok && cleared.patch.maxRedemptions).toBeNull();
  });

  it("keeps a minimum order of 0 as 0", () => {
    const r = parseSimpleCodeEdit(fd(prefilled(stored)), "percent", stored);
    expect(r.ok && r.patch.minOrderSatang).toBe(0);
  });

  it("round-trips a fixed code and a free-shipping code with nulls", () => {
    const fixed: SimpleCodeStored = {
      ...stored,
      valuePercent: null,
      valueSatang: 15050,
      startsAt: null,
      endsAt: null,
      maxRedemptions: null,
      maxPerCustomer: null,
      minOrderSatang: null,
      description: null,
    };
    const r = parseSimpleCodeEdit(fd(prefilled(fixed)), "fixed_satang", fixed);
    expect(
      r.ok && simpleCodeChanged({ ...fixed, active: false }, r.patch, false),
    ).toBe(false);
    const free = { ...fixed, valueSatang: null };
    const r2 = parseSimpleCodeEdit(fd(prefilled(free)), "free_shipping", free);
    expect(
      r2.ok && simpleCodeChanged({ ...free, active: true }, r2.patch, true),
    ).toBe(false);
  });

  it("still validates a changed value", () => {
    const f = prefilled(stored);
    f.value_percent = "0";
    const r = parseSimpleCodeEdit(fd(f), "percent", stored);
    expect(r.ok ? null : r.error).toBe("value_percent");
  });
});
