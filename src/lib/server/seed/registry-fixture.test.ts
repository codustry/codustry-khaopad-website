import { describe, expect, it } from "vitest";
import {
  countRowsSql,
  parseCountOutput,
  seedId,
  validateFixture,
} from "./registry-fixture";

/**
 * #201: the registry seed wrote every entry with INSERT OR REPLACE under
 * an id derived from `key`. With `key` omitted every entry got the same
 * id, collapsed onto one row, and the script still printed "7 entries".
 */

const collections = [
  {
    apiId: "pricing_tier",
    fields: [{ apiId: "name", type: "text" }],
  },
  {
    apiId: "feature",
    fields: [{ apiId: "label", type: "text" }],
  },
];

function errorsOf(input: unknown): string[] {
  const result = validateFixture(input);
  return result.ok ? [] : result.errors;
}

describe("validateFixture", () => {
  it("rejects entries with neither key nor slug, naming each one", () => {
    const errors = errorsOf({
      collections,
      entries: [
        { collection: "pricing_tier", data: { name: "Basic" } },
        { collection: "pricing_tier", data: { name: "Pro" } },
      ],
    });
    expect(errors).toHaveLength(2);
    expect(errors[0]).toContain("entries[0]");
    expect(errors[0]).toContain('collection "pricing_tier"');
    expect(errors[0]).toContain('neither "key" nor "slug"');
    expect(errors[1]).toContain("entries[1]");
  });

  it("defaults key to slug, so a flat fixture needs no keys", () => {
    const result = validateFixture({
      collections,
      entries: [
        { collection: "pricing_tier", slug: "basic" },
        { collection: "pricing_tier", slug: "pro" },
        { collection: "pricing_tier", slug: "team" },
      ],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const ids = result.fixture.entries.map((e) => e.id);
    expect(new Set(ids).size).toBe(3);
    expect(result.fixture.entries.map((e) => e.key)).toEqual([
      "basic",
      "pro",
      "team",
    ]);
  });

  it("lets relations point at a slug-derived key", () => {
    const result = validateFixture({
      collections,
      entries: [
        { collection: "feature", slug: "sso" },
        {
          collection: "pricing_tier",
          slug: "team",
          relations: { features: ["sso"] },
        },
      ],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.fixture.edges).toEqual([
      {
        id: `${seedId("ent", "team")}_features_0`,
        entryId: seedId("ent", "team"),
        fieldApiId: "features",
        targetId: seedId("ent", "sso"),
        position: 0,
      },
    ]);
  });

  it("rejects duplicate keys", () => {
    const errors = errorsOf({
      collections,
      entries: [
        { key: "a", collection: "pricing_tier", slug: "basic" },
        { key: "a", collection: "pricing_tier", slug: "pro" },
      ],
    });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('key "a" is already used by entries[0]');
  });

  it("suggests an explicit key when a slug-derived key clashes across collections", () => {
    const errors = errorsOf({
      collections,
      entries: [
        { collection: "pricing_tier", slug: "basic" },
        { collection: "feature", slug: "basic" },
      ],
    });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('add an explicit "key"');
  });

  it("rejects distinct keys that sanitise to the same id", () => {
    const errors = errorsOf({
      collections,
      entries: [
        { key: "a-b", collection: "pricing_tier", slug: "one" },
        { key: "a_b", collection: "pricing_tier", slug: "two" },
      ],
    });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('both map to id "seed_ent_a_b"');
  });

  it("rejects distinct long keys that truncate to the same id", () => {
    const prefix = "x".repeat(70);
    const errors = errorsOf({
      collections,
      entries: [
        { key: `${prefix}1`, collection: "pricing_tier", slug: "one" },
        { key: `${prefix}2`, collection: "pricing_tier", slug: "two" },
      ],
    });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("both map to id");
  });

  it("rejects a duplicate slug within a collection (the UNIQUE index would REPLACE it)", () => {
    const errors = errorsOf({
      collections,
      entries: [
        { key: "one", collection: "pricing_tier", slug: "basic" },
        { key: "two", collection: "pricing_tier", slug: "basic" },
      ],
    });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain(
      'slug "basic" is already used in collection "pricing_tier"',
    );
  });

  it("rejects entries whose collection is not in the fixture", () => {
    const errors = errorsOf({
      collections,
      entries: [{ key: "x", collection: "nope" }],
    });
    expect(errors).toEqual([
      'entries[0], collection "nope": collection "nope" is not defined in this fixture',
    ]);
  });

  it("rejects relations to unknown keys before anything is written", () => {
    const errors = errorsOf({
      collections,
      entries: [
        { key: "t", collection: "pricing_tier", relations: { f: ["ghost"] } },
      ],
    });
    expect(errors).toEqual([
      'entry "t" relation "f" references unknown key "ghost"',
    ]);
  });

  it("rejects collections and fields whose ids collide", () => {
    const errors = errorsOf({
      collections: [
        { apiId: "a_b", fields: [{ apiId: "c", type: "text" }] },
        { apiId: "a", fields: [{ apiId: "b_c", type: "text" }] },
        { apiId: "a", fields: [] },
      ],
      entries: [],
    });
    expect(errors).toContain(
      'field "a.b_c" and "a_b.c" both map to id "seed_fld_a_b_c"',
    );
    expect(errors).toContain('collections[2]: duplicate collection "a"');
  });

  it("rejects a non-object fixture and non-array sections", () => {
    expect(errorsOf(null)).toEqual(["fixture must be a JSON object"]);
    expect(errorsOf({ collections: {}, entries: {} })).toHaveLength(2);
  });

  it("keeps ids unchanged for existing keys (re-seeding stays idempotent)", () => {
    expect(seedId("ent", "brand_northwind")).toBe("seed_ent_brand_northwind");
    expect(seedId("col", "product_line")).toBe("seed_col_product_line");
  });
});

describe("countRowsSql", () => {
  it("chunks ids and quotes them", () => {
    const ids = ["a", "b", "c'd"];
    expect(countRowsSql("entries", ids, 2)).toEqual([
      "SELECT count(*) AS n FROM entries WHERE id IN ('a', 'b')",
      "SELECT count(*) AS n FROM entries WHERE id IN ('c''d')",
    ]);
  });

  it("returns no statements for no ids", () => {
    expect(countRowsSql("entry_relations", [])).toEqual([]);
  });
});

describe("parseCountOutput", () => {
  it("reads n from wrangler --json output", () => {
    const out = `[{"results":[{"n":7}],"success":true,"meta":{}}]`;
    expect(parseCountOutput(out)).toBe(7);
  });

  it("tolerates a banner before the JSON", () => {
    expect(parseCountOutput(`warning: foo\n[{"results":[{"n":0}]}]`)).toBe(0);
  });

  it("throws rather than guessing when the count is missing", () => {
    expect(() => parseCountOutput(`[{"results":[]}]`)).toThrow();
    expect(() => parseCountOutput("no json")).toThrow();
  });
});
