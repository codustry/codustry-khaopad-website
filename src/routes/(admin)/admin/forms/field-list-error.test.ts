import { describe, expect, it } from "vitest";
import { fieldListError } from "./field-list-error";

describe("fieldListError", () => {
  const fields = [
    { name: "email", kind: "email", label: "Email" },
    { name: "consent", kind: "checkbox", label: "" },
    { name: "", kind: "text", label: "" },
  ];

  it("names the field by number and field name", () => {
    const msg = fieldListError({ index: 1, problem: "label" }, fields);
    expect(msg).toContain("2");
    expect(msg).toContain("consent");
    expect(msg).toMatch(/label/i);
  });

  it("still names the field by number without a field name", () => {
    expect(fieldListError({ index: 2, problem: "label" }, fields)).toContain(
      "3",
    );
    expect(fieldListError({ index: 2, problem: "name" }, fields)).toContain(
      "3",
    );
  });

  it("never falls back to a bare 'malformed'", () => {
    const msg = fieldListError({ index: -1, problem: "shape" }, null);
    expect(msg).not.toMatch(/malformed/i);
    expect(msg.length).toBeGreaterThan(10);
  });
});
