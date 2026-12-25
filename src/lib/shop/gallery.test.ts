import { describe, expect, it } from "vitest";
import { moveItem, storefrontGallery } from "./gallery";

describe("moveItem", () => {
  const list = ["a", "b", "c", "d"];

  it("moves an item later and earlier", () => {
    expect(moveItem(list, 0, 2)).toEqual(["b", "c", "a", "d"]);
    expect(moveItem(list, 3, 0)).toEqual(["d", "a", "b", "c"]);
    expect(moveItem(list, 1, 2)).toEqual(["a", "c", "b", "d"]);
  });

  it("never mutates the input and clamps out-of-range indices", () => {
    const copy = moveItem(list, 2, 99);
    expect(copy).toEqual(["a", "b", "d", "c"]);
    expect(list).toEqual(["a", "b", "c", "d"]);
    expect(moveItem(list, -5, 1)).toEqual(["b", "a", "c", "d"]);
  });

  it("returns an equal copy for a no-op move or an empty list", () => {
    const same = moveItem(list, 1, 1);
    expect(same).toEqual(list);
    expect(same).not.toBe(list);
    expect(moveItem([], 0, 1)).toEqual([]);
  });
});

describe("storefrontGallery", () => {
  it("uses the gallery when there is one", () => {
    const g = [
      { mediaId: "m1", alt: null },
      { mediaId: "m2", alt: "Back" },
    ];
    expect(storefrontGallery(g, "m9")).toEqual(g);
  });

  it("falls back to the featured image, then to nothing", () => {
    expect(storefrontGallery([], "m9")).toEqual([{ mediaId: "m9", alt: null }]);
    expect(storefrontGallery([], null)).toEqual([]);
  });
});
