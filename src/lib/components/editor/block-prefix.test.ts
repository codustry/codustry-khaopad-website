import { describe, expect, it } from "vitest";
import { blockPrefix } from "./block-prefix";

describe("blockPrefix", () => {
  it("adds a blank line after text", () => {
    expect(blockPrefix("**bold words**")).toBe("\n\n");
  });
  it("completes a single newline to a blank line", () => {
    expect(blockPrefix("line\n")).toBe("\n");
  });
  it("adds nothing at the start or after a blank line", () => {
    expect(blockPrefix("")).toBe("");
    expect(blockPrefix("para\n\n")).toBe("");
  });
});
