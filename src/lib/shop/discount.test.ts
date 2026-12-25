import { describe, expect, it } from "vitest";
import { discountErrorMessage } from "./discount";

describe("discountErrorMessage", () => {
  it("maps every validation reason to a specific message", () => {
    const reasons = [
      "NOT_FOUND",
      "INACTIVE",
      "NOT_STARTED",
      "EXPIRED",
      "SUBTOTAL_TOO_LOW",
      "MAX_REDEMPTIONS_HIT",
      "MAX_PER_CUSTOMER_HIT",
      "RATE_LIMITED",
    ];
    const generic = discountErrorMessage("SOMETHING_ELSE");
    for (const r of reasons) {
      const msg = discountErrorMessage(r);
      expect(msg).toBeTruthy();
      expect(msg).not.toBe(generic);
    }
  });
});
