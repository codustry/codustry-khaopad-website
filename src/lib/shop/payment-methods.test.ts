import { describe, expect, it } from "vitest";
import { offeredMethods, pickMethod } from "./payment-methods";

const none = { promptpay: false, card: false };

describe("offeredMethods", () => {
  it("hides gateway methods when no gateway is configured", () => {
    expect(
      offeredMethods({
        locale: "th",
        gateway: none,
        promptpayDirect: true,
        cod: true,
      }),
    ).toEqual(["promptpay_direct", "cod"]);
  });

  it("puts PromptPay first for Thai and card first otherwise", () => {
    const gateway = { promptpay: true, card: true };
    expect(
      offeredMethods({
        locale: "th",
        gateway,
        promptpayDirect: false,
        cod: false,
      })[0],
    ).toBe("promptpay");
    expect(
      offeredMethods({
        locale: "en",
        gateway,
        promptpayDirect: false,
        cod: false,
      })[0],
    ).toBe("card");
  });

  it("offers card alone when only a card gateway is set up", () => {
    expect(
      offeredMethods({
        locale: "th",
        gateway: { promptpay: false, card: true },
        promptpayDirect: false,
        cod: false,
      }),
    ).toEqual(["card"]);
  });
});

describe("pickMethod", () => {
  it("keeps a choice that is still offered", () => {
    expect(pickMethod("cod", ["promptpay_direct", "cod"])).toBe("cod");
  });

  it("moves an unavailable default to the first offered method", () => {
    expect(pickMethod("promptpay", ["promptpay_direct", "cod"])).toBe(
      "promptpay_direct",
    );
  });

  it("leaves the choice alone when nothing is offered", () => {
    expect(pickMethod("promptpay", [])).toBe("promptpay");
  });
});
