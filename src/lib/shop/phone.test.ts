import { describe, expect, it } from "vitest";
import { normalizePhone } from "./phone";

describe("normalizePhone", () => {
  it("normalises the ways Thai numbers are typed to E.164", () => {
    for (const input of [
      "0812345678",
      "081-234-5678",
      "081 234 5678",
      "(081) 234-5678",
      "+66812345678",
      "+66 81 234 5678",
      "66812345678",
      "0066812345678",
      "812345678",
      "  0812345678  ",
    ]) {
      expect(normalizePhone(input), input).toBe("+66812345678");
    }
    expect(normalizePhone("021234567")).toBe("+6621234567");
  });

  it("keeps other countries' E.164 numbers", () => {
    expect(normalizePhone("+1 415 555 0100")).toBe("+14155550100");
    expect(normalizePhone("+44 20 7946 0958")).toBe("+442079460958");
  });

  it("rejects what can't be a phone number", () => {
    for (const input of [
      null,
      undefined,
      "",
      "   ",
      "abc",
      "081234567x",
      "+0812345678",
      "08123",
      "+66812345678901",
      "a@example.com",
    ]) {
      expect(normalizePhone(input), String(input)).toBeNull();
    }
  });
});
