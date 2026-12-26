import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { validateFixture } from "./registry-fixture";

/** The shipped demo fixture must pass the validation the seed now runs. */
describe("scripts/fixtures/registry-demo.json", () => {
  it("validates, with every entry and edge resolved", () => {
    const raw = JSON.parse(
      readFileSync(
        join(process.cwd(), "scripts/fixtures/registry-demo.json"),
        "utf8",
      ),
    );
    const result = validateFixture(raw);
    expect(result.ok ? [] : result.errors).toEqual([]);
    if (!result.ok) return;
    expect(result.fixture.entries).toHaveLength(raw.entries.length);
    expect(result.fixture.edges.length).toBeGreaterThan(0);
  });
});
