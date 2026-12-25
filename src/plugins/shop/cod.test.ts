import { describe, expect, it } from "vitest";
import {
  COD_LIMITS,
  canFulfilUnpaid,
  codCollectionTxId,
  codProblem,
  parseCodSettings,
} from "./cod";

const on = parseCodSettings({ enabled: true, feeSatang: 3000 });

describe("parseCodSettings", () => {
  it("falls back to off for anything odd", () => {
    expect(parseCodSettings(null)).toEqual({
      enabled: false,
      feeSatang: 0,
      maxOrderSatang: 0,
      allowedZones: [],
    });
    expect(parseCodSettings("{not json").enabled).toBe(false);
    expect(parseCodSettings({ enabled: "yes" }).enabled).toBe(false);
  });
  it("keeps only integer satang within limits", () => {
    expect(parseCodSettings({ feeSatang: 30.5 }).feeSatang).toBe(0);
    expect(parseCodSettings({ feeSatang: -1 }).feeSatang).toBe(0);
    expect(
      parseCodSettings({ feeSatang: COD_LIMITS.maxFeeSatang + 1 }).feeSatang,
    ).toBe(0);
    expect(parseCodSettings({ maxOrderSatang: 500000 }).maxOrderSatang).toBe(
      500000,
    );
  });
  it("dedupes zone ids and drops junk", () => {
    expect(
      parseCodSettings({ allowedZones: ["a", "a", 3, "", "b", "x".repeat(65)] })
        .allowedZones,
    ).toEqual(["a", "b"]);
  });
});

describe("codProblem", () => {
  const ok = { totalSatang: 35310, zoneId: "zone-th", shipsGoods: true };
  it("off, nothing to ship", () => {
    expect(codProblem(parseCodSettings(null), ok)).toBe("disabled");
    expect(codProblem(on, { ...ok, shipsGoods: false })).toBe("no_shipping");
  });
  it("zones: empty list = everywhere; a list must contain the zone", () => {
    expect(codProblem(on, { ...ok, zoneId: null })).toBeNull();
    const th = { ...on, allowedZones: ["zone-th"] };
    expect(codProblem(th, ok)).toBeNull();
    expect(codProblem(th, { ...ok, zoneId: "zone-row" })).toBe("zone");
    expect(codProblem(th, { ...ok, zoneId: null })).toBe("zone");
  });
  it("the cap includes the fee; at the cap is allowed; 0 = no cap", () => {
    expect(codProblem({ ...on, maxOrderSatang: 35310 }, ok)).toBeNull();
    expect(codProblem({ ...on, maxOrderSatang: 35309 }, ok)).toBe("over_max");
    expect(
      codProblem({ ...on, maxOrderSatang: 0 }, { ...ok, totalSatang: 9e9 }),
    ).toBeNull();
  });
});

describe("canFulfilUnpaid", () => {
  it("only an unpaid COD order", () => {
    expect(
      canFulfilUnpaid({ financialStatus: "pending", providerName: "cod" }),
    ).toBe(true);
    expect(
      canFulfilUnpaid({ financialStatus: "paid", providerName: "cod" }),
    ).toBe(false);
    expect(
      canFulfilUnpaid({ financialStatus: "cancelled", providerName: "cod" }),
    ).toBe(false);
    for (const p of ["beam", "stripe", "promptpay_direct", "manual", null]) {
      expect(
        canFulfilUnpaid({ financialStatus: "pending", providerName: p }),
      ).toBe(false);
    }
  });
});

describe("codCollectionTxId", () => {
  it("is deterministic per order and reference", async () => {
    const a = await codCollectionTxId("o1", "ref");
    expect(a).toMatch(/^ptx_cod_[0-9a-f]{24}$/);
    expect(await codCollectionTxId("o1", "ref")).toBe(a);
    expect(await codCollectionTxId("o2", "ref")).not.toBe(a);
    expect(await codCollectionTxId("o1", "ref2")).not.toBe(a);
  });
});
