/**
 * Redirects + 404 log against real SQLite with every migration replayed
 * (better-sqlite3 behind the shared D1 shim). Covers:
 *   - slug-change rows: chains collapse, renaming back leaves no loop;
 *   - locale-less rows answering under every locale prefix;
 *   - the hook: only a 404 is redirected or logged, a 200 is untouched;
 *   - the page, product and collection rename paths writing rows.
 */
import type Database from "better-sqlite3";
import type { RequestEvent } from "@sveltejs/kit";
import { drizzle } from "drizzle-orm/d1";
import { beforeEach, describe, expect, it } from "vitest";
import { d1Shim, migratedDatabase } from "../testing/sqlite-d1";
import { D1ContentProvider } from "../content/providers/d1";
import { ShopService } from "$plugins/shop/service";
import { renameProductSlug } from "$plugins/shop/product-slug";
import {
  listNotFound,
  recordNotFound,
  recordSlugChange,
  resolveRedirect,
  upsertRedirect,
} from "./redirects";
import { redirectsHook } from "./redirects-hook";

let sqlite: Database.Database;
let d1: D1Database;
let db: ReturnType<typeof drizzle>;
const LOCALES = ["en", "th"];

beforeEach(() => {
  sqlite = migratedDatabase();
  d1 = d1Shim(sqlite);
  db = drizzle(d1);
});

const rows = () =>
  sqlite
    .prepare(
      `SELECT from_path, to_path, source FROM redirects ORDER BY from_path`,
    )
    .all();

describe("recordSlugChange", () => {
  it("writes old → new and collapses chains", async () => {
    await recordSlugChange(db, "/products", "a", "b");
    await recordSlugChange(db, "/products", "b", "c");
    expect(rows()).toEqual([
      { from_path: "/products/a", to_path: "/products/c", source: "auto" },
      { from_path: "/products/b", to_path: "/products/c", source: "auto" },
    ]);
  });

  it("renaming back drops the redirect from the live path (no loop)", async () => {
    await recordSlugChange(db, "/collections", "a", "b");
    await recordSlugChange(db, "/collections", "b", "a");
    expect(rows()).toEqual([
      {
        from_path: "/collections/b",
        to_path: "/collections/a",
        source: "auto",
      },
    ]);
    expect(
      await resolveRedirect(db, "/en/collections/a", "", LOCALES),
    ).toBeNull();
  });

  it("is a no-op for an unchanged slug", async () => {
    await recordSlugChange(db, "", "same", "same");
    expect(rows()).toEqual([]);
  });
});

describe("resolveRedirect", () => {
  it("answers every locale prefix from one locale-less row", async () => {
    await recordSlugChange(db, "/products", "old", "new");
    expect(
      await resolveRedirect(db, "/th/products/old", "?a=1", LOCALES),
    ).toMatchObject({
      location: "/th/products/new?a=1",
      statusCode: 301,
    });
    expect(
      await resolveRedirect(db, "/en/products/old/", "", LOCALES),
    ).toMatchObject({
      location: "/en/products/new",
    });
  });

  it("prefers an exact locale-specific row", async () => {
    await upsertRedirect(
      db,
      { fromPath: "/promo", toPath: "/sale", statusCode: 301 },
      "manual",
    );
    await upsertRedirect(
      db,
      { fromPath: "/th/promo", toPath: "/th/thai-sale", statusCode: 302 },
      "manual",
    );
    expect(await resolveRedirect(db, "/th/promo", "", LOCALES)).toMatchObject({
      location: "/th/thai-sale",
      statusCode: 302,
    });
    expect(await resolveRedirect(db, "/en/promo", "", LOCALES)).toMatchObject({
      location: "/en/sale",
    });
  });

  it("never redirects a path to itself", async () => {
    sqlite
      .prepare(
        `INSERT INTO redirects (id, from_path, to_path, status_code, source, hits, created_at, updated_at)
         VALUES ('x', '/loop', '/loop', 301, 'manual', 0, 'n', 'n')`,
      )
      .run();
    expect(await resolveRedirect(db, "/loop", "", LOCALES)).toBeNull();
  });
});

describe("404 log", () => {
  it("counts per day and hides paths a redirect now covers", async () => {
    const now = new Date("2026-06-10T12:00:00Z");
    await recordNotFound(db, "/gone", now);
    await recordNotFound(db, "/gone", now);
    await recordNotFound(db, "/gone", new Date("2026-06-09T12:00:00Z"));
    await recordNotFound(db, "/fixed", now);
    await recordNotFound(db, "/ancient", new Date("2026-01-01T00:00:00Z"));
    await upsertRedirect(
      db,
      { fromPath: "/fixed", toPath: "/new", statusCode: 301 },
      "manual",
    );

    // Covered through a locale-less row: hidden as well.
    await recordNotFound(db, "/th/fixed", now);
    const list = await listNotFound(db, { now, supportedLocales: LOCALES });
    expect(list).toEqual([{ path: "/gone", hits: 3, lastSeen: "2026-06-10" }]);
    // Past the retention window: pruned, not just hidden.
    const left = sqlite
      .prepare(`SELECT path FROM not_found_daily WHERE path = '/ancient'`)
      .all();
    expect(left).toEqual([]);
  });
});

describe("redirectsHook", () => {
  function event(path: string, init: Partial<RequestEvent> = {}): RequestEvent {
    const url = new URL(`https://site.example${path}`);
    return {
      url,
      request: new Request(url),
      isDataRequest: false,
      locals: { surface: "www", platformReady: true } as App.Locals,
      platform: { env: { DB: d1, SUPPORTED_LOCALES: "en,th" } },
      ...init,
    } as unknown as RequestEvent;
  }
  const respond = (status: number) => async () =>
    new Response("body", { status });
  const flush = () => new Promise((r) => setTimeout(r, 10));

  it("redirects a 404 that a row covers and counts the hit", async () => {
    await recordSlugChange(db, "/products", "old", "new");
    const res = await redirectsHook({
      event: event("/th/products/old"),
      resolve: respond(404),
    });
    expect(res.status).toBe(301);
    expect(res.headers.get("location")).toBe("/th/products/new");
    await flush();
    expect(sqlite.prepare(`SELECT hits FROM redirects`).get()).toEqual({
      hits: 1,
    });
  });

  it("logs an uncovered 404 and returns it unchanged", async () => {
    const res = await redirectsHook({
      event: event("/Nope/?q=1"),
      resolve: respond(404),
    });
    expect(res.status).toBe(404);
    expect(await res.text()).toBe("body");
    await flush();
    expect(
      sqlite.prepare(`SELECT path, hits FROM not_found_daily`).all(),
    ).toEqual([{ path: "/nope", hits: 1 }]);
  });

  it("leaves successful, admin, data and non-GET requests alone", async () => {
    await upsertRedirect(
      db,
      { fromPath: "/live", toPath: "/elsewhere", statusCode: 301 },
      "manual",
    );
    expect(
      (await redirectsHook({ event: event("/live"), resolve: respond(200) }))
        .status,
    ).toBe(200);
    const admin = event("/admin/x", {
      locals: { surface: "admin", platformReady: true } as App.Locals,
    });
    expect(
      (await redirectsHook({ event: admin, resolve: respond(404) })).status,
    ).toBe(404);
    const data = event("/live", { isDataRequest: true });
    expect(
      (await redirectsHook({ event: data, resolve: respond(404) })).status,
    ).toBe(404);
    const post = event("/live", {
      request: new Request("https://site.example/live", { method: "POST" }),
    });
    expect(
      (await redirectsHook({ event: post, resolve: respond(404) })).status,
    ).toBe(404);
    await flush();
    expect(
      sqlite.prepare(`SELECT count(*) n FROM not_found_daily`).get(),
    ).toEqual({ n: 0 });
  });
});

describe("rename paths write redirects", () => {
  beforeEach(() => {
    sqlite
      .prepare(
        `INSERT INTO users (id, email, name, role, created_at, updated_at)
         VALUES ('u1', 'a@example.com', 'A', 'admin', 'n', 'n')`,
      )
      .run();
  });

  it("page slug rename (D1ContentProvider.updatePage)", async () => {
    const provider = new D1ContentProvider(d1);
    const page = await provider.createPage({
      authorId: "u1",
      slug: "about-us",
      status: "published",
      localizations: { en: { title: "About", body: "x" } },
    });
    await provider.updatePage(page.id, { slug: "about" });
    expect(rows()).toEqual([
      { from_path: "/about-us", to_path: "/about", source: "auto" },
    ]);
    expect(
      await resolveRedirect(db, "/th/about-us", "", LOCALES),
    ).toMatchObject({
      location: "/th/about",
    });
  });

  it("product slug rename (renameProductSlug)", async () => {
    const svc = new ShopService(d1);
    const id = await svc.createProduct({
      status: "active",
      localizations: { en: { title: "Classic Tee" } },
      variants: [{ sku: "CT-1", priceSatang: 100, optionValueIds: [] }],
    });
    await svc.createProduct({
      status: "active",
      localizations: { en: { title: "Taken" } },
      variants: [{ sku: "T-1", priceSatang: 100, optionValueIds: [] }],
    });
    expect(await renameProductSlug(d1, id, "Classic Tee")).toBeNull();
    expect(await renameProductSlug(d1, id, "Cotton Tee")).toEqual({
      from: "classic-tee",
      to: "cotton-tee",
    });
    await expect(renameProductSlug(d1, id, "taken")).rejects.toThrow(
      /already exists/,
    );
    expect(rows()).toEqual([
      {
        from_path: "/products/classic-tee",
        to_path: "/products/cotton-tee",
        source: "auto",
      },
    ]);
  });
});
