import { describe, expect, it, vi } from "vitest";
import { migratedDatabase, d1Shim } from "$lib/server/testing/sqlite-d1";
import { ShopService } from "$plugins/shop/service";
import { reserveVariant } from "$plugins/shop/inventory";
import {
  MAX_PURGE_URLS,
  markProductChanged,
  pathsForChanges,
  productCachePurgeHook,
  purgePaths,
  trackProductChanges,
} from "./cache-purge";

const NOW = "2026-01-01T00:00:00.000Z";

function seed() {
  const db = migratedDatabase();
  const p = (id: string, slug: string) =>
    db
      .prepare(
        `INSERT INTO shop_products (id, slug, status, created_at, updated_at) VALUES (?, ?, 'active', ?, ?)`,
      )
      .run(id, slug, NOW, NOW);
  p("p1", "pad-thai-kit");
  p("p2", "green-curry");
  db.prepare(
    `INSERT INTO shop_product_variants (id, product_id, status, title_cached, price_satang) VALUES ('v1', 'p1', 'active', 'Default', 10000)`,
  ).run();
  db.prepare(
    `INSERT INTO shop_inventory_items (id, variant_id, tracked) VALUES ('i1', 'v1', 1)`,
  ).run();
  db.prepare(
    `INSERT INTO shop_inventory_levels (item_id, location_id, on_hand, reserved) VALUES ('i1', 'default', 5, 0)`,
  ).run();
  const c = (id: string, slug: string, kind = "manual") =>
    db
      .prepare(
        `INSERT INTO shop_collections (id, slug, status, kind, created_at, updated_at) VALUES (?, ?, 'active', ?, ?, ?)`,
      )
      .run(id, slug, kind, NOW, NOW);
  c("c1", "kits");
  c("c2", "curries");
  c("c3", "new-in", "smart");
  db.prepare(
    `INSERT INTO shop_collection_products (collection_id, product_id, position) VALUES ('c1', 'p1', 0), ('c2', 'p2', 0)`,
  ).run();
  return d1Shim(db);
}

describe("change tracking", () => {
  it("records nothing outside a tracked request", async () => {
    markProductChanged("p1"); // must not throw
    const { changes } = await trackProductChanges(async () => undefined);
    expect(changes.size).toBe(0);
  });

  it("records service and inventory writes inside a tracked request", async () => {
    const d1 = seed();
    const svc = new ShopService(d1);
    const { changes } = await trackProductChanges(async () => {
      await svc.updateVariant("v1", { priceSatang: 12000 });
      await reserveVariant(d1, "v1", 1);
      await svc.updateProductStatus("p2", "draft");
    });
    expect([...changes].sort()).toEqual(["product:p2", "variant:v1"]);
  });

  it("captures the slug of a deleted product", async () => {
    const d1 = seed();
    const { changes } = await trackProductChanges(() =>
      new ShopService(d1).deleteProduct("p2"),
    );
    expect(changes.has("slug:green-curry")).toBe(true);
  });
});

describe("pathsForChanges", () => {
  it("maps a variant change to its product, listings and collections in every locale", async () => {
    const d1 = seed();
    const paths = await pathsForChanges(
      d1 as never,
      new Set(["variant:v1"] as const),
    );
    expect(paths).toEqual(
      expect.arrayContaining([
        "/en/products/pad-thai-kit",
        "/th/products/pad-thai-kit",
        "/en/products",
        "/th/collections",
        "/en/collections/kits",
        "/th/collections/kits",
        "/en/collections/new-in",
      ]),
    );
    // Not a collection the product is in.
    expect(paths).not.toContain("/en/collections/curries");
    expect(paths.every((p) => /^\/(en|th)\//.test(p))).toBe(true);
  });

  it("caps the number of URLs", async () => {
    const d1 = seed();
    const many = new Set(
      Array.from({ length: 50 }, (_, i) => `slug:s${i}` as const),
    );
    expect(await pathsForChanges(d1 as never, many)).toHaveLength(
      MAX_PURGE_URLS,
    );
  });
});

describe("purgePaths", () => {
  it("deletes absolute URLs on the request origin", async () => {
    const del = vi.fn(async () => true);
    const n = await purgePaths({ delete: del }, "https://shop.example", [
      "/en/products/a",
    ]);
    expect(n).toBe(1);
    expect((del.mock.calls[0] as unknown as [Request])[0].url).toBe(
      "https://shop.example/en/products/a",
    );
  });
});

describe("productCachePurgeHook", () => {
  function event(
    method: string,
    d1: unknown,
    del: (r: Request) => Promise<boolean>,
  ) {
    const waits: Promise<unknown>[] = [];
    return {
      waits,
      event: {
        request: new Request("https://shop.example/admin/x", { method }),
        url: new URL("https://shop.example/admin/x"),
        platform: {
          env: { DB: d1 },
          caches: { default: { delete: del } },
          context: { waitUntil: (p: Promise<unknown>) => waits.push(p) },
        },
      },
    };
  }

  it("purges after a successful write that changed a product", async () => {
    const d1 = seed();
    const del = vi.fn(async () => true);
    const { event: e, waits } = event("POST", d1, del);
    const res = await productCachePurgeHook({
      event: e as never,
      resolve: (async () => {
        await new ShopService(d1).updateProduct("p1", { vendor: "X" });
        return new Response("ok");
      }) as never,
    });
    await Promise.all(waits);
    expect(res.status).toBe(200);
    const urls = del.mock.calls.map((c) => (c as unknown as [Request])[0].url);
    expect(urls).toContain("https://shop.example/en/products/pad-thai-kit");
    expect(urls).toContain("https://shop.example/th/products/pad-thai-kit");
  });

  it("does nothing for GETs, failed writes or writes that touched no product", async () => {
    const d1 = seed();
    const del = vi.fn(async () => true);
    for (const [method, status, touch] of [
      ["GET", 200, true],
      ["POST", 400, true],
      ["POST", 200, false],
    ] as const) {
      const { event: e, waits } = event(method, d1, del);
      await productCachePurgeHook({
        event: e as never,
        resolve: (async () => {
          if (touch) markProductChanged("p1");
          return new Response("x", { status });
        }) as never,
      });
      await Promise.all(waits);
    }
    expect(del).not.toHaveBeenCalled();
  });
});
