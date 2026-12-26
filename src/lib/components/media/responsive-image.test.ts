import { describe, expect, it } from "vitest";
import { responsiveSources } from "./responsive-image";

describe("responsiveSources", () => {
  it("serves the original without transforms", () => {
    expect(responsiveSources("/api/media/abc", false)).toEqual({
      src: "/api/media/abc",
      srcset: undefined,
    });
  });

  it("emits resized URLs when transforms are on", () => {
    const out = responsiveSources("/api/media/abc", true);
    expect(out.src).toBe(
      "/cdn-cgi/image/width=1920,format=auto,quality=85/api/media/abc",
    );
    expect(out.srcset).toContain("width=640");
  });

  it("passes absolute URLs through", () => {
    expect(responsiveSources("https://cdn.example/x.jpg", true).src).toBe(
      "https://cdn.example/x.jpg",
    );
  });
});
