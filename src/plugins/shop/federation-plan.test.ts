import { describe, expect, it } from "vitest";
import { planRefs, type StoredRefRow } from "./federation";

const row = (
  product_id: string,
  ref_kind: string,
  position: number,
  created_at = `2026-01-0${position + 1}T00:00:00.000Z`,
  created_by: string | null = "u-old",
): StoredRefRow => ({ product_id, ref_kind, position, created_at, created_by });

const NOW = "2026-12-26T00:00:00.000Z";

describe("planRefs", () => {
  const stored = [row("p3", "featured", 0), row("p1", "mentioned", 1)];

  it("an untouched save in catalogue order changes nothing", () => {
    // The editor posts checked boxes in catalogue order (p1 before p3).
    const r = planRefs(
      stored,
      [
        { productId: "p1", refKind: "mentioned" },
        { productId: "p3", refKind: "featured" },
      ],
      "u-new",
      NOW,
    );
    expect(r.changed).toBe(false);
    expect(r.rows).toEqual(stored);
  });

  it("adding a ref keeps stored order and timestamps, appends the new one", () => {
    const r = planRefs(
      stored,
      [
        { productId: "p1", refKind: "mentioned" },
        { productId: "p2", refKind: "promoted" },
        { productId: "p3", refKind: "featured" },
      ],
      "u-new",
      NOW,
    );
    expect(r.changed).toBe(true);
    expect(r.rows).toEqual([
      row("p3", "featured", 0, stored[0].created_at),
      row("p1", "mentioned", 1, stored[1].created_at),
      {
        product_id: "p2",
        ref_kind: "promoted",
        position: 2,
        created_at: NOW,
        created_by: "u-new",
      },
    ]);
  });

  it("removing a ref keeps the others' created_at", () => {
    const r = planRefs(
      stored,
      [{ productId: "p1", refKind: "mentioned" }],
      "u-new",
      NOW,
    );
    expect(r.changed).toBe(true);
    expect(r.rows).toEqual([row("p1", "mentioned", 0, stored[1].created_at)]);
  });

  it("clearing all refs is a change; clearing none is not", () => {
    expect(planRefs(stored, [], null, NOW)).toEqual({
      changed: true,
      rows: [],
    });
    expect(planRefs([], [], null, NOW).changed).toBe(false);
  });

  it("dedupes and defaults the kind to mentioned", () => {
    const r = planRefs(
      [],
      [{ productId: "p1" }, { productId: "p1" }],
      "u",
      NOW,
    );
    expect(r.rows).toEqual([
      {
        product_id: "p1",
        ref_kind: "mentioned",
        position: 0,
        created_at: NOW,
        created_by: "u",
      },
    ]);
  });

  it("explicit positions set the order", () => {
    const r = planRefs(
      stored,
      [
        { productId: "p1", refKind: "mentioned", position: 0 },
        { productId: "p3", refKind: "featured", position: 1 },
      ],
      null,
      NOW,
    );
    expect(r.changed).toBe(true);
    expect(r.rows.map((x) => x.product_id)).toEqual(["p1", "p3"]);
    expect(r.rows[0].created_at).toBe(stored[1].created_at);
  });
});
