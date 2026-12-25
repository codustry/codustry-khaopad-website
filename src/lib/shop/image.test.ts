import { describe, expect, it } from "vitest";
import { mediaPath, shopImageSources, SHOP_IMAGE_WIDTHS } from "./image";

describe("shopImageSources", () => {
  it("serves the original with no srcset when transforms are off", () => {
    expect(shopImageSources("m1", { transforms: false })).toEqual({
      src: "/api/media/m1",
    });
  });

  it("builds a width srcset through /cdn-cgi/image when transforms are on", () => {
    const out = shopImageSources("m1", { transforms: true });
    expect(out.src).toBe(
      "/cdn-cgi/image/width=640,format=auto,quality=85/api/media/m1",
    );
    const entries = out.srcset!.split(", ");
    expect(entries).toHaveLength(SHOP_IMAGE_WIDTHS.length);
    expect(entries[0]).toBe(
      "/cdn-cgi/image/width=160,format=auto,quality=85/api/media/m1 160w",
    );
    expect(entries.at(-1)).toMatch(/ 1024w$/);
  });

  it("encodes the media id", () => {
    expect(mediaPath("a b/c")).toBe("/api/media/a%20b%2Fc");
  });
});
