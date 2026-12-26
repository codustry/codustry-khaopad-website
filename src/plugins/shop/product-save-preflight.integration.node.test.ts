/**
 * The product editor's save writes in several statements with no
 * rollback, so everything a later write can refuse is validated before
 * the first one. Before this, a slug rename (and its auto 301) and the
 * product fields were committed and THEN a duplicate SKU failed the
 * save, while the editor reported that nothing was saved.
 */
import Database from "better-sqlite3";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { D1ContentProvider } from "$lib/server/content/providers/d1";
import { d1Shim, migratedDatabase } from "$lib/server/testing/sqlite-d1";
import { ShopService, ShopValidationError } from "$plugins/shop/service";
import { actions } from "../../routes/(admin)/admin/shop/products/[id]/+page.server";

let sqlite: Database.Database;
let d1: D1Database;
let content: D1ContentProvider;
let env: App.Platform["env"];

const user = { id: "admin1", role: "super_admin", email: "a@example.com" };

beforeEach(() => {
  sqlite = migratedDatabase();
  d1 = d1Shim(sqlite);
  content = new D1ContentProvider(d1);
  env = {
    DB: d1,
    BETTER_AUTH_SECRET: "test-master-secret-0123456789abcdef",
  } as unknown as App.Platform["env"];
  sqlite
    .prepare(
      `INSERT INTO users (id, name, email, email_verified, role, created_at, updated_at)
       VALUES ('admin1', 'Admin', 'a@example.com', 1, 'super_admin', '2026-01-01', '2026-01-01')`,
    )
    .run();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("ok")),
  );
});

async function product(title: string, skus: string[]) {
  const svc = new ShopService(d1);
  const id = await svc.createProduct({
    status: "active",
    vendor: "Vendor A",
    localizations: { en: { title } },
    variants: skus.map((sku) => ({
      sku,
      priceSatang: 20000,
      optionValueIds: [],
    })),
  });
  return (await svc.getProduct(id))!;
}

async function save(pid: string, fields: Record<string, string>) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return actions.save({
    request: new Request("https://shop.example.com/x", {
      method: "POST",
      body: fd,
    }),
    locals: { user, content },
    platform: { env },
    params: { id: pid },
  } as never);
}

function redirectCount(): number {
  return (
    sqlite.prepare("SELECT count(*) AS n FROM redirects").get() as {
      n: number;
    }
  ).n;
}

describe("product save is validated before anything is written", () => {
  it("a duplicate SKU fails the save without renaming the slug, adding a redirect or saving fields", async () => {
    await product("Other pen", ["PEN-TAKEN"]);
    const p = await product("Brass pen", ["PEN-1"]);
    const v = `variant_${p.variants[0].id}`;
    const before = redirectCount();

    const res = (await save(p.id, {
      title_en: "Renamed pen",
      vendor: "Vendor B",
      slug: "renamed-pen",
      [`${v}_price`]: "200.00",
      [`${v}_sku`]: "PEN-TAKEN",
    })) as { status?: number; data?: { field?: string } };

    expect(res.status).toBe(400);
    expect(res.data?.field).toBe("sku");
    const after = (await new ShopService(d1).getProduct(p.id))!;
    expect(after.slug).toBe(p.slug);
    expect(after.vendor).toBe("Vendor A");
    expect(after.localizations.en.title).toBe("Brass pen");
    expect(after.variants[0].sku).toBe("PEN-1");
    expect(redirectCount()).toBe(before);
  });

  it("an invalid bundle component fails the save before the rename", async () => {
    const p = await product("Gift set", ["SET-1"]);
    const v = `variant_${p.variants[0].id}`;
    const fd: Record<string, string> = {
      title_en: "Gift set",
      slug: "gift-set-renamed",
      is_bundle: "on",
      bundle_component_variant: "var_does_not_exist",
      bundle_component_qty: "1",
      [`${v}_price`]: "200.00",
      [`${v}_sku`]: "SET-1",
    };
    const res = (await save(p.id, fd)) as { status?: number };
    expect(res.status).toBe(400);
    const after = (await new ShopService(d1).getProduct(p.id))!;
    expect(after.slug).toBe(p.slug);
    expect(after.isBundle).toBe(false);
  });

  it("still lets two variants of one product swap SKUs in order", async () => {
    const p = await product("Tee", ["TEE-S", "TEE-M"]);
    const [a, b] = p.variants;
    const svc = new ShopService(d1);
    // a takes b's SKU while b still holds it: the sequential UPDATEs
    // would hit UNIQUE, so the pre-check refuses it too.
    await expect(
      svc.assertVariantSkusAvailable([
        { id: a.id, sku: b.sku },
        { id: b.id, sku: a.sku },
      ]),
    ).rejects.toBeInstanceOf(ShopValidationError);
    // Freeing the SKU first is fine, as are blanks and unchanged SKUs.
    await expect(
      svc.assertVariantSkusAvailable([
        { id: b.id, sku: "TEE-M2" },
        { id: a.id, sku: "TEE-M" },
        { id: b.id, sku: "" },
      ]),
    ).resolves.toBeUndefined();
    await expect(
      svc.assertVariantSkusAvailable([
        { id: a.id, sku: a.sku },
        { id: b.id, sku: b.sku },
      ]),
    ).resolves.toBeUndefined();
  });
});
