import { describe, expect, it } from "vitest";
import { altTextUpdate } from "./alt-text";

describe("altTextUpdate", () => {
  it("writes nothing when the sheet is saved untouched", () => {
    expect(altTextUpdate("ผ้าคราม", "ผ้าคราม")).toBeUndefined();
    // Stored with spaces, posted trimmed: still unchanged.
    expect(altTextUpdate("Indigo scarf", "  Indigo scarf ")).toBeUndefined();
    expect(altTextUpdate("", null)).toBeUndefined();
    expect(altTextUpdate("  ", "")).toBeUndefined();
  });

  it("stores a changed value trimmed, and clears to null", () => {
    expect(altTextUpdate(" New alt ", "Old")).toBe("New alt");
    expect(altTextUpdate("", "Old")).toBeNull();
    expect(altTextUpdate("Added", null)).toBe("Added");
  });
});
