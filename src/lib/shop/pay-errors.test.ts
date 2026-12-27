import { describe, expect, it } from "vitest";
import { payErrorMessage } from "./pay-errors";

describe("payErrorMessage", () => {
  it("never echoes operator detail for an unconfigured provider", () => {
    const msg = payErrorMessage("PAYMENT_PROVIDER_NOT_CONFIGURED");
    expect(msg).toBeTruthy();
    expect(msg).not.toMatch(/BEAM_|STRIPE_|\/admin|not configured/i);
    expect(msg).not.toBe(payErrorMessage(undefined));
  });

  it("maps stock and state refusals to their own messages", () => {
    const generic = payErrorMessage("SOMETHING_ELSE");
    for (const code of ["OUT_OF_STOCK", "ORDER_NOT_PENDING"]) {
      expect(payErrorMessage(code)).not.toBe(generic);
    }
  });
});
