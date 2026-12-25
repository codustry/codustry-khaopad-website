import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  checkCodCollectedOrder,
  validatePaymentRecordRequest,
} from "./payments-contract";

const FIXTURES = new URL(
  "../../../../contracts/connectors/fixtures/",
  import.meta.url,
).pathname;
const fixture = (name: string) =>
  JSON.parse(readFileSync(FIXTURES + name, "utf8"));

describe("payments contract", () => {
  it("the request fixture is valid and the response fixture keeps the invariants", () => {
    const req = fixture("payments.post.request.json");
    expect(validatePaymentRecordRequest(req)).toEqual({ ok: true });
    expect(
      checkCodCollectedOrder(fixture("payments.post.response.json"), req),
    ).toEqual({ ok: true });
  });

  it("lists every problem in a bad request", () => {
    const r = validatePaymentRecordRequest({
      source_ref: "",
      method: "cash",
      amount_satang: -5,
      currency: "usd",
      collected_at: "soon",
      note: 7,
      surprise: 1,
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors).toHaveLength(7);
    expect(validatePaymentRecordRequest(null).ok).toBe(false);
    expect(validatePaymentRecordRequest([]).ok).toBe(false);
  });

  it("optional fields may be absent or null", () => {
    expect(
      validatePaymentRecordRequest({
        source_ref: "r-1",
        method: "cod",
        amount_satang: 100,
        currency: "THB",
        collected_at: null,
        note: null,
      }),
    ).toEqual({ ok: true });
  });

  it("catches a response that is not a single COD payment of the total", () => {
    const fx = fixture("payments.post.response.json");
    const req = fixture("payments.post.request.json");
    const two = { ...fx, payments: [...fx.payments, fx.payments[0]] };
    expect(checkCodCollectedOrder(two, req).ok).toBe(false);
    const gateway = {
      ...fx,
      payments: [{ ...fx.payments[0], kind: "charge", provider: "beam" }],
    };
    expect(checkCodCollectedOrder(gateway, req).ok).toBe(false);
    expect(checkCodCollectedOrder(fx, { ...req, amount_satang: 1 }).ok).toBe(
      false,
    );
  });
});
