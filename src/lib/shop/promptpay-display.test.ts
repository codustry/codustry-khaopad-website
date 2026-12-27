import { describe, expect, it } from "vitest";
import {
  formatPromptpayId,
  promptpayIdDigits,
  transferAmount,
} from "./promptpay-display";

describe("promptpay display", () => {
  it("groups a mobile number and a national ID", () => {
    expect(formatPromptpayId("0812345678")).toBe("081-234-5678");
    expect(formatPromptpayId("1234567890123")).toBe("1-2345-67890-12-3");
  });

  it("copies digits only", () => {
    expect(promptpayIdDigits("081-234-5678")).toBe("0812345678");
  });

  it("formats the amount for a bank app", () => {
    expect(transferAmount(81000)).toBe("810.00");
    expect(transferAmount(5)).toBe("0.05");
  });
});
