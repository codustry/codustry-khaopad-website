import { describe, expect, it } from "vitest";
import { listingPageTitle } from "./title-template";

describe("listingPageTitle", () => {
  it("applies the site's title template", () => {
    expect(
      listingPageTitle("ร้านค้า", {
        template: "{title} | บ้านละไม",
        siteName: "บ้านละไม",
      }),
    ).toBe("ร้านค้า | บ้านละไม");
  });

  it("puts the page name first without a template", () => {
    expect(listingPageTitle("Blog", { template: "", siteName: "Shop" })).toBe(
      "Blog — Shop",
    );
  });

  it("returns the bare title with no site name", () => {
    expect(listingPageTitle("Blog", { siteName: "" })).toBe("Blog");
  });
});
