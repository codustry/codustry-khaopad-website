import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  __resetHomeLoaderForTests,
  setHomeLoader,
  type HomeLoaderContext,
} from "./home-loader";
import { load } from "../../routes/(www)/[locale]/+page.server";

const run = () =>
  (load as unknown as (e: unknown) => Promise<Record<string, unknown>>)({
    params: { locale: "en" },
    url: new URL("https://example.com/en"),
    locals: { content: { getSettings: async () => null } },
    cookies: { get: () => undefined },
    platform: { env: {} },
  });

describe("home load + deployment home loader", () => {
  beforeEach(() => __resetHomeLoaderForTests());
  afterEach(() => vi.restoreAllMocks());

  it("without a loader the data shape is unchanged (no deployment key)", async () => {
    const data = await run();
    // `featured` (v5.1): products, collections and articles for the home.
    expect(Object.keys(data).sort()).toEqual([
      "featured",
      "hero",
      "locale",
      "seo",
    ]);
  });

  it("puts loader data under data.deployment and passes the context", async () => {
    const loader = vi.fn(async (_ctx: HomeLoaderContext) => ({
      slides: [1, 2],
    }));
    setHomeLoader(loader);
    const data = await run();
    expect(data.deployment).toEqual({ slides: [1, 2] });
    expect(loader.mock.calls[0][0]).toMatchObject({ locale: "en" });
    expect(Object.keys(data).sort()).toEqual([
      "deployment",
      "featured",
      "hero",
      "locale",
      "seo",
    ]);
  });

  it("supports synchronous loaders", async () => {
    setHomeLoader(() => ({ a: 1 }));
    expect((await run()).deployment).toEqual({ a: 1 });
  });

  it("cannot clobber engine keys", async () => {
    setHomeLoader(() => ({ seo: "x", hero: "x", locale: "xx" }));
    const data = await run();
    expect(data.locale).toBe("en");
    expect(data.seo).not.toBe("x");
    expect(data.hero).toEqual({ title: null, subtitle: null });
    expect(data.deployment).toEqual({ seo: "x", hero: "x", locale: "xx" });
  });

  it("a throwing loader is logged and yields deployment: null", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    setHomeLoader(async () => {
      throw new Error("cms down");
    });
    const data = await run();
    expect(data.deployment).toBeNull();
    expect(data.locale).toBe("en");
    expect(spy).toHaveBeenCalled();
  });
});
