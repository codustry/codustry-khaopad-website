import { describe, expect, it } from "vitest";
import { payLinkHelpKind, primaryActionKind } from "./order-actions";

describe("primaryActionKind", () => {
  it("an unpaid cash-on-delivery order offers Fulfil, not Copy pay link", () => {
    // COD stays pending until the courier brings the cash back. Even if a
    // pay link were offered, shipping must win: on phones the primary is
    // the only Fulfil control.
    expect(
      primaryActionKind({
        canFulfil: true,
        canDeliver: false,
        payLinkOffered: true,
      }),
    ).toBe("fulfil");
  });

  it("a shipped, unpaid cash-on-delivery order offers Mark delivered", () => {
    expect(
      primaryActionKind({
        canFulfil: false,
        canDeliver: true,
        payLinkOffered: true,
      }),
    ).toBe("deliver");
  });

  it("an online order awaiting payment offers Copy pay link", () => {
    expect(
      primaryActionKind({
        canFulfil: false,
        canDeliver: false,
        payLinkOffered: true,
      }),
    ).toBe("payLink");
  });

  it("nothing to do: no primary action", () => {
    expect(
      primaryActionKind({
        canFulfil: false,
        canDeliver: false,
        payLinkOffered: false,
      }),
    ).toBeNull();
  });
});

describe("payLinkHelpKind", () => {
  it("direct PromptPay is confirmed by slip review, not automatically", () => {
    expect(payLinkHelpKind("promptpay_direct")).toBe("slip");
  });

  it("gateway providers confirm by themselves", () => {
    for (const p of ["beam", "stripe", null]) {
      expect(payLinkHelpKind(p)).toBe("provider");
    }
  });
});
