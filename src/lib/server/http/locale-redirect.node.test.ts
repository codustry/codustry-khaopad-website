import { describe, expect, it } from "vitest";
import type { Cookies } from "@sveltejs/kit";
import { cookieName } from "$lib/paraglide/runtime";
import { localeRedirect } from "./locale-redirect";
import { GET as productGET } from "../../../routes/(www)/products/[slug]/+server";
import { GET as collectionsGET } from "../../../routes/(www)/collections/+server";

function cookies(values: Record<string, string> = {}): Cookies {
  return { get: (name: string) => values[name] } as unknown as Cookies;
}

describe("localeRedirect", () => {
  it("301s cookie-less visitors to the default locale, keeping the query", () => {
    const res = localeRedirect(
      cookies(),
      new URL("https://x.test/products/kit?variant=SKU-1"),
      "/products/kit",
    );
    expect(res.status).toBe(301);
    expect(res.headers.get("location")).toBe("/en/products/kit?variant=SKU-1");
  });

  it("302s to the cookie locale without caching", () => {
    const res = localeRedirect(
      cookies({ [cookieName]: "th" }),
      new URL("https://x.test/products/kit"),
      "/products/kit",
    );
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/th/products/kit");
    expect(res.headers.get("cache-control")).toContain("no-store");
  });

  it("ignores an unknown cookie locale", () => {
    const res = localeRedirect(
      cookies({ [cookieName]: "xx" }),
      new URL("https://x.test/collections"),
      "/collections",
    );
    expect(res.headers.get("location")).toBe("/en/collections");
  });
});

describe("unprefixed shop routes", () => {
  it("/products/<slug> redirects to the prefixed product page", async () => {
    const res = (await productGET({
      cookies: cookies(),
      url: new URL("https://x.test/products/pad-thai-kit"),
      params: { slug: "pad-thai-kit" },
    } as never)) as Response;
    expect(res.status).toBe(301);
    expect(res.headers.get("location")).toBe("/en/products/pad-thai-kit");
  });

  it("/collections redirects to the prefixed collections index", async () => {
    const res = (await collectionsGET({
      cookies: cookies({ [cookieName]: "th" }),
      url: new URL("https://x.test/collections"),
      params: {},
    } as never)) as Response;
    expect(res.headers.get("location")).toBe("/th/collections");
  });
});
