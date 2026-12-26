/**
 * RegistryService entry writes against real SQLite with every migration:
 *   - partial updates keep the inverted index (and `unique`) intact
 *   - an optional field can be cleared, and its index row follows
 *   - deleteEntry invalidates cached payloads
 *   - explicit slugs that normalise to "" are rejected cleanly
 */
import type Database from "better-sqlite3";
import { beforeEach, describe, expect, it } from "vitest";
import { RegistryService } from "./service";
import { RegistryError } from "./types";
import { d1Shim, migratedDatabase } from "../../testing/sqlite-d1";

let sqlite: Database.Database;
let svc: RegistryService;
let writes: string[][];

beforeEach(async () => {
  sqlite = migratedDatabase();
  writes = [];
  svc = new RegistryService(d1Shim(sqlite), {
    supportedLocales: ["en", "th"],
    defaultLocale: "en",
    onWrite: (ids) => writes.push(ids),
  });
  await svc.createCollection({ apiId: "products", localized: true });
  await svc.addField("products", {
    apiId: "title",
    type: "text",
    localized: true,
    required: true,
  });
  await svc.addField("products", { apiId: "sku", type: "text", unique: true });
  await svc.addField("products", { apiId: "note", type: "text" });
});

function indexRows(entryId: string) {
  return sqlite
    .prepare(
      `SELECT field_api_id AS f, locale AS l, value_text AS v
         FROM entry_field_index WHERE entry_id = ? ORDER BY f, l`,
    )
    .all(entryId) as { f: string; l: string | null; v: string }[];
}

async function createApple() {
  return svc.upsertEntry("products", {
    data: { sku: "SKU-1", note: "hello" },
    localizations: { en: { title: "Apple" }, th: { title: "แอปเปิล" } },
  });
}

describe("upsertEntry index integrity", () => {
  it("a partial update keeps index rows for fields and locales it didn't send", async () => {
    const e = await createApple();
    const before = indexRows(e.id);
    expect(before.map((r) => `${r.f}/${r.l ?? "-"}`)).toEqual(
      expect.arrayContaining(["sku/-", "title/en", "title/th"]),
    );

    await svc.upsertEntry("products", {
      id: e.id,
      localizations: { en: { title: "Apple 2" } },
    });
    const after = indexRows(e.id);
    expect(after).toContainEqual({ f: "sku", l: null, v: "SKU-1" });
    expect(after).toContainEqual({ f: "title", l: "th", v: "แอปเปิล" });
    expect(after).toContainEqual({ f: "title", l: "en", v: "Apple 2" });

    // ...so `unique` still holds.
    await expect(
      svc.upsertEntry("products", {
        data: { sku: "SKU-1" },
        localizations: { en: { title: "Pear" } },
      }),
    ).rejects.toMatchObject({ code: "UNIQUE_VIOLATION" });
  });

  it("an emptied optional field is cleared in the document and the index", async () => {
    const e = await createApple();
    const updated = await svc.upsertEntry("products", {
      id: e.id,
      data: { note: "" },
    });
    const data = JSON.parse(
      (
        sqlite
          .prepare(`SELECT data_json FROM entries WHERE id = ?`)
          .get(e.id) as {
          data_json: string;
        }
      ).data_json,
    );
    expect(data).not.toHaveProperty("note");
    expect(data.sku).toBe("SKU-1");
    expect(updated).toBeTruthy();
    expect(indexRows(e.id).some((r) => r.f === "note")).toBe(false);
    expect(indexRows(e.id)).toContainEqual({ f: "sku", l: null, v: "SKU-1" });
  });

  it("an emptied optional localized field is cleared for that locale only", async () => {
    await svc.addField("products", {
      apiId: "tagline",
      type: "text",
      localized: true,
    });
    const e = await svc.upsertEntry("products", {
      localizations: {
        en: { title: "Apple", tagline: "crisp" },
        th: { title: "แอปเปิล", tagline: "กรอบ" },
      },
    });
    await svc.upsertEntry("products", {
      id: e.id,
      localizations: { en: { title: "Apple", tagline: "" } },
    });
    const locs = sqlite
      .prepare(
        `SELECT locale, data_json FROM entry_localizations WHERE entry_id = ?`,
      )
      .all(e.id) as { locale: string; data_json: string }[];
    const byLocale = Object.fromEntries(
      locs.map((l) => [l.locale, JSON.parse(l.data_json)]),
    );
    expect(byLocale.en).not.toHaveProperty("tagline");
    expect(byLocale.th.tagline).toBe("กรอบ");
  });

  it("a required field still can't be cleared", async () => {
    const e = await createApple();
    await expect(
      svc.upsertEntry("products", {
        id: e.id,
        localizations: { en: { title: "" } },
      }),
    ).rejects.toMatchObject({ code: "REQUIRED_FIELD_MISSING" });
  });
});

describe("deleteEntry", () => {
  it("invalidates the collection's cached payloads", async () => {
    const e = await createApple();
    writes = [];
    await svc.deleteEntry(e.id);
    expect(writes).toHaveLength(1);
    expect(writes[0]).toContain("products");
  });
});

describe("explicit slugs", () => {
  it("rejects a slug that normalises to empty with a RegistryError", async () => {
    const attempt = svc.upsertEntry("products", {
      slug: "ภาษา",
      localizations: { en: { title: "Thai" } },
    });
    await expect(attempt).rejects.toBeInstanceOf(RegistryError);
    await expect(attempt).rejects.toMatchObject({ code: "INVALID_VALUE" });
  });

  it("treats a blank slug as not supplied", async () => {
    const e = await svc.upsertEntry("products", {
      slug: "  ",
      localizations: { en: { title: "Blank Slug" } },
    });
    expect(e.slug).toBe("blank-slug");
  });

  it("normalises slug-typed field values", async () => {
    await svc.addField("products", { apiId: "handle", type: "slug" });
    const e = await svc.upsertEntry("products", {
      data: { handle: "My Handle" },
      localizations: { en: { title: "Handle" } },
    });
    expect(JSON.parse(e.dataJson).handle).toBe("my-handle");
    await expect(
      svc.upsertEntry("products", {
        data: { handle: "ไทย" },
        localizations: { en: { title: "Other" } },
      }),
    ).rejects.toMatchObject({ code: "INVALID_VALUE" });
  });
});
