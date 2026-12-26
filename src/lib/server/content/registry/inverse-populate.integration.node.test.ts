/**
 * Inverse relations (`config.inverseOf`) — populate a collection by the
 * name another collection's relation field gave its back-edge.
 *
 * Runs the real registry query layer (createRegistryQuery → QueryEngine)
 * and the real RegistryService against the real migrations on in-memory
 * SQLite, with a Map-backed KV standing in for CONTENT_CACHE.
 */
import Database from "better-sqlite3";
import { readFileSync, readdirSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { createRegistryQuery, type RegistryQuery } from "./index";
import { RegistryError } from "./types";

const MIGRATIONS_DIR = new URL("../../../../../drizzle", import.meta.url)
  .pathname;

function d1Shim(db: Database.Database): D1Database {
  const run = (sql: string, params: unknown[]) => {
    const stmt = db.prepare(sql);
    if (stmt.reader) {
      return { results: stmt.all(...params), success: true, meta: {} };
    }
    const info = stmt.run(...params);
    return { results: [], success: true, meta: { changes: info.changes } };
  };
  const makeStmt = (sql: string, params: unknown[] = []): D1PreparedStatement =>
    ({
      bind: (...p: unknown[]) => makeStmt(sql, p),
      all: async () => run(sql, params),
      run: async () => run(sql, params),
      first: async () =>
        (run(sql, params).results as Record<string, unknown>[])[0] ?? null,
      raw: async () =>
        (run(sql, params).results as Record<string, unknown>[]).map((r) =>
          Object.values(r),
        ),
    }) as unknown as D1PreparedStatement;
  return {
    prepare: (sql: string) => makeStmt(sql),
    batch: async (s: D1PreparedStatement[]) =>
      Promise.all(s.map((x) => x.run())),
  } as unknown as D1Database;
}

function memoryKv(): KVNamespace {
  const m = new Map<string, string>();
  return {
    get: async (k: string, type?: string) => {
      const v = m.get(k);
      if (v === undefined) return null;
      return type === "json" ? JSON.parse(v) : v;
    },
    put: async (k: string, v: string) => void m.set(k, v),
  } as unknown as KVNamespace;
}

let sqlite: Database.Database;
let reg: RegistryQuery;

type Row = Record<string, unknown>;
/** A populated list off a result row. */
const list = (v: unknown): Row[] => v as Row[];

const names = (r: { data: Array<Record<string, unknown>> }) =>
  r.data.map((e) => e.slug);
const lines = (e: Record<string, unknown>) =>
  list(e.product_lines).map((l) => l.slug);

/** brand ←(product_line.brand, inverseOf product_lines)— plus a variant. */
async function schema() {
  const s = reg.service;
  await s.createCollection({ apiId: "brand", localized: false });
  await s.createCollection({ apiId: "product_line", localized: false });
  await s.createCollection({ apiId: "variant", localized: false });
  await s.addField("brand", { apiId: "name", type: "text" });
  await s.addField("product_line", { apiId: "name", type: "text" });
  await s.addField("product_line", {
    apiId: "brand",
    type: "relation",
    config: { target: "brand", cardinality: "one", inverseOf: "product_lines" },
  });
  await s.addField("variant", {
    apiId: "line",
    type: "relation",
    config: {
      target: "product_line",
      cardinality: "one",
      inverseOf: "variants",
    },
  });
}

async function addBrand(slug: string) {
  return reg.service.upsertEntry("brand", {
    slug,
    status: "published",
    data: { name: slug },
  });
}
async function addLine(
  slug: string,
  brandId: string | null,
  status: "published" | "draft" = "published",
  createdAt?: string,
) {
  const e = await reg.service.upsertEntry("product_line", {
    slug,
    status,
    data: { name: slug },
    relations: brandId ? { brand: [brandId] } : undefined,
  });
  if (createdAt) {
    sqlite
      .prepare("UPDATE entries SET created_at=? WHERE id=?")
      .run(createdAt, e.id);
  }
  return e;
}

beforeEach(async () => {
  sqlite = new Database(":memory:");
  for (const file of readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith(".sql"))
    .sort()) {
    const sql = readFileSync(`${MIGRATIONS_DIR}/${file}`, "utf8");
    for (const stmt of sql.split("--> statement-breakpoint")) {
      if (stmt.trim()) sqlite.exec(stmt);
    }
  }
  reg = createRegistryQuery({
    DB: d1Shim(sqlite),
    CONTENT_CACHE: memoryKv(),
    SUPPORTED_LOCALES: "en,th",
    DEFAULT_LOCALE: "en",
  } as unknown as App.Platform["env"]);
  await schema();
});

describe("inverse populate", () => {
  it("returns each target's own entries, batched across targets", async () => {
    const a = await addBrand("a");
    const b = await addBrand("b");
    await addBrand("c");
    await addLine("a1", a.id);
    await addLine("b1", b.id);
    await addLine("a2", a.id);
    await addLine("orphan", null);

    const res = await reg.find("brand", {
      sort: "slug",
      populate: { product_lines: true },
    });
    expect(names(res)).toEqual(["a", "b", "c"]);
    expect(lines(res.data[0])).toEqual(["a1", "a2"]);
    expect(lines(res.data[1])).toEqual(["b1"]);
    expect(res.data[2].product_lines).toEqual([]);
    // root + count + edges + sources — independent of brand count.
    expect(res.meta.queryCount).toBe(4);
    // Document fields are flattened like any populated entry.
    expect(list(res.data[0].product_lines)[0].name).toBe("a1");
  });

  it("is a list even when the owning field is cardinality one", async () => {
    const a = await addBrand("a");
    await addLine("only", a.id);
    const res = await reg.find("brand", { populate: { product_lines: true } });
    expect(Array.isArray(res.data[0].product_lines)).toBe(true);
  });

  it("orders by edge position, then createdAt, then id", async () => {
    const a = await addBrand("a");
    const l3 = await addLine("late", a.id, "published", "2026-03-01");
    const l1 = await addLine("early", a.id, "published", "2026-01-01");
    const l2 = await addLine("mid", a.id, "published", "2026-02-01");
    // Same createdAt → id breaks the tie.
    const t1 = await addLine("tie1", a.id, "published", "2026-04-01");
    const t2 = await addLine("tie2", a.id, "published", "2026-04-01");
    const tieOrder = [t1, t2].sort((x, y) => (x.id < y.id ? -1 : 1));
    expect(l1 && l2 && l3).toBeTruthy();

    const res = await reg.find("brand", { populate: { product_lines: true } });
    expect(lines(res.data[0])).toEqual([
      "early",
      "mid",
      "late",
      ...tieOrder.map((e) => e.slug),
    ]);

    // An explicit edge position outranks creation time.
    sqlite
      .prepare("UPDATE entry_relations SET position=-1 WHERE entry_id=?")
      .run(l3.id);
    const again = await reg.find("brand", {
      populate: { product_lines: true },
    });
    expect(lines(again.data[0])[0]).toBe("late");
  });

  it("honours onlyPublished for the populated side", async () => {
    const a = await addBrand("a");
    await addLine("live", a.id);
    await addLine("wip", a.id, "draft");
    const pub = await reg.find("brand", {
      onlyPublished: true,
      populate: { product_lines: true },
    });
    expect(lines(pub.data[0])).toEqual(["live"]);
    const admin = await reg.find("brand", {
      populate: { product_lines: true },
    });
    expect(lines(admin.data[0]).sort()).toEqual(["live", "wip"]);
  });

  it("honours `fields` selection on the populated rows", async () => {
    const a = await addBrand("a");
    await addLine("a1", a.id);
    const res = await reg.find("brand", {
      populate: { product_lines: { fields: ["slug"] } },
    });
    expect(res.data[0].product_lines).toEqual([
      { id: expect.any(String), slug: "a1" },
    ]);
  });

  it("passes locale down to nested populate through an inverse", async () => {
    await reg.service.createCollection({ apiId: "tagline", localized: true });
    await reg.service.addField("tagline", {
      apiId: "text",
      type: "text",
      localized: true,
    });
    await reg.service.addField("product_line", {
      apiId: "tagline",
      type: "relation",
      config: { target: "tagline", cardinality: "one" },
    });
    // `localizations` on product_line needs a localized field of its own.
    const a = await addBrand("a");
    const tag = await reg.service.upsertEntry("tagline", {
      slug: "t",
      status: "published",
      localizations: { en: { text: "Hello" }, th: { text: "สวัสดี" } },
    });
    await reg.service.upsertEntry("product_line", {
      slug: "a1",
      status: "published",
      data: { name: "a1" },
      relations: { brand: [a.id], tagline: [tag.id] },
    });
    const res = await reg.find("brand", {
      locale: "th",
      populate: {
        product_lines: {
          populate: { tagline: { populate: { localizations: true } } },
        },
      },
    });
    const t = list(res.data[0].product_lines)[0].tagline as Row;
    expect(Object.keys(t.localizations as Row)).toEqual(["th"]);
  });

  it("populates nested through an inverse, in both directions", async () => {
    const a = await addBrand("a");
    const l = await addLine("a1", a.id);
    const v = await reg.service.upsertEntry("variant", {
      slug: "v1",
      status: "published",
      relations: { line: [l.id] },
    });
    const res = await reg.find("brand", {
      populate: { product_lines: { populate: { variants: true } } },
    });
    const line = list(res.data[0].product_lines)[0];
    expect(list(line.variants).map((x) => x.id)).toEqual([v.id]);

    // …and forward from the inverse's rows, back to the root's collection.
    const back = await reg.find("brand", {
      populate: { product_lines: { populate: { brand: true } } },
    });
    expect((list(back.data[0].product_lines)[0].brand as Row).slug).toBe("a");
  });

  it("chunks past D1's 100-bound-parameter limit", async () => {
    // Enforce D1's limit in the shim: more than 100 binds throws.
    const real = d1Shim(sqlite);
    const limited = {
      ...real,
      prepare: (sql: string) => {
        const stmt = real.prepare(sql);
        return {
          bind: (...p: unknown[]) => {
            if (p.length > 100) throw new Error(`too many binds: ${p.length}`);
            return stmt.bind(...p);
          },
        };
      },
    } as unknown as D1Database;
    const strict = createRegistryQuery({
      DB: limited,
      SUPPORTED_LOCALES: "en,th",
    } as unknown as App.Platform["env"]);

    const insB = sqlite.prepare(
      `INSERT INTO entries (id,collection_id,slug,status,data_json,created_at,updated_at)
       SELECT ?, id, ?, 'published', '{}', ?, ? FROM collections WHERE api_id=?`,
    );
    const insE = sqlite.prepare(
      `INSERT INTO entry_relations (id,entry_id,field_api_id,target_kind,target_entry_id,position,created_at)
       VALUES (?,?,?,'entry',?,0,'n')`,
    );
    const N = 230;
    for (let i = 0; i < N; i++) {
      const pad = String(i).padStart(3, "0");
      insB.run(`b${pad}`, `b${pad}`, "n", "n", "brand");
      insB.run(
        `l${pad}`,
        `l${pad}`,
        `2026-01-01T00:00:${pad}`,
        "n",
        "product_line",
      );
      insE.run(`e${pad}`, `l${pad}`, "brand", `b${pad}`);
    }
    // A second line for one brand, so grouping across chunks is exercised.
    insB.run("lx", "lx", "2027", "n", "product_line");
    insE.run("ex", "lx", "brand", "b229");

    const res = await strict.find("brand", {
      limit: 100,
      sort: "slug",
      populate: { product_lines: true },
    });
    expect(res.data).toHaveLength(100);
    expect(res.data.every((b) => list(b.product_lines).length === 1)).toBe(
      true,
    );
    // Sources: more than 100 distinct ids → chunked load of entries.
    const wide = await strict.find("brand", {
      limit: 100,
      sort: "-slug",
      populate: { product_lines: true },
    });
    const top = wide.data[0];
    expect(top.slug).toBe("b229");
    expect(lines(top)).toEqual(["l229", "lx"]);
    expect(wide.data.every((b) => list(b.product_lines).length >= 1)).toBe(
      true,
    );
  });

  it("does not leak another collection's same-named field", async () => {
    // `variant` also gets a field called `brand` pointing at brand.
    await reg.service.addField("variant", {
      apiId: "brand",
      type: "relation",
      config: { target: "brand", cardinality: "one" },
    });
    const a = await addBrand("a");
    await reg.service.upsertEntry("variant", {
      slug: "stray",
      status: "published",
      relations: { brand: [a.id] },
    });
    await addLine("a1", a.id);
    const res = await reg.find("brand", { populate: { product_lines: true } });
    expect(lines(res.data[0])).toEqual(["a1"]);
  });

  it("ignores external edges", async () => {
    const a = await addBrand("a");
    await addLine("a1", a.id);
    sqlite
      .prepare(
        `INSERT INTO entry_relations (id,entry_id,field_api_id,target_kind,target_namespace,target_ref,position,created_at)
         SELECT 'x', id, 'brand', 'external', 'acme', 'M1', 0, 'n' FROM entries WHERE slug='a1'`,
      )
      .run();
    const res = await reg.find("brand", { populate: { product_lines: true } });
    expect(lines(res.data[0])).toEqual(["a1"]);
  });

  it("is not part of populate=*, and unknown names still throw", async () => {
    const a = await addBrand("a");
    await addLine("a1", a.id);
    const star = await reg.find("brand", { populate: { "*": true } });
    expect("product_lines" in star.data[0]).toBe(false);
    await expect(
      reg.find("brand", { populate: { nope: true } }),
    ).rejects.toMatchObject({ code: "UNKNOWN_RELATION" });
  });

  it("leaves queries that don't use inverses untouched", async () => {
    const a = await addBrand("a");
    await addLine("a1", a.id);
    const res = await reg.find("brand", { sort: "slug" });
    expect(res.meta.queryCount).toBe(2);
    expect(Object.keys(res.data[0]).sort()).toEqual(
      [
        "id",
        "name",
        "publishedAt",
        "slug",
        "status",
        "createdAt",
        "updatedAt",
      ].sort(),
    );
    const fwd = await reg.find("product_line", { populate: { brand: true } });
    expect((fwd.data[0].brand as Row).slug).toBe("a");
  });
});

describe("inverse name clashes", () => {
  it("a field the target owns wins at read time", async () => {
    const a = await addBrand("a");
    await addLine("a1", a.id);
    // Simulate a row that predates write-time validation: insert a
    // `product_lines` field on brand directly.
    sqlite
      .prepare(
        `INSERT INTO collection_fields (id,collection_id,api_id,type,required,localized,"unique",promoted,config_json,position,created_at,updated_at)
         SELECT 'f', id, 'product_lines', 'relation', 0,0,0,0,
           '{"target":"variant","cardinality":"many"}', 9, 'n','n' FROM collections WHERE api_id='brand'`,
      )
      .run();
    reg = createRegistryQuery({
      DB: d1Shim(sqlite),
      SUPPORTED_LOCALES: "en,th",
    } as unknown as App.Platform["env"]);
    const res = await reg.find("brand", { populate: { product_lines: true } });
    // Own field (→ variant, no edges) answered, not the inverse.
    expect(res.data[0].product_lines).toEqual([]);
  });

  it("addField rejects an inverse name that is a field on the target", async () => {
    await expect(
      reg.service.addField("variant", {
        apiId: "to_brand",
        type: "relation",
        config: { target: "brand", cardinality: "one", inverseOf: "name" },
      }),
    ).rejects.toMatchObject({ code: "DUPLICATE_API_ID" });
  });

  it("addField rejects two inverses of one name on one target", async () => {
    await expect(
      reg.service.addField("variant", {
        apiId: "to_brand",
        type: "relation",
        config: {
          target: "brand",
          cardinality: "one",
          inverseOf: "product_lines",
        },
      }),
    ).rejects.toMatchObject({ code: "DUPLICATE_API_ID" });
  });

  it("addField rejects a field that would shadow an existing inverse", async () => {
    await expect(
      reg.service.addField("brand", { apiId: "product_lines", type: "text" }),
    ).rejects.toBeInstanceOf(RegistryError);
  });

  it("addField rejects an invalid or reserved inverse name", async () => {
    for (const inverseOf of ["Bad Name", "localizations", "id"]) {
      await expect(
        reg.service.addField("variant", {
          apiId: `x_${inverseOf.length}`,
          type: "relation",
          config: { target: "brand", cardinality: "one", inverseOf },
        }),
      ).rejects.toBeInstanceOf(RegistryError);
    }
  });
});

describe("inverse cache invalidation", () => {
  it("editing a source entry invalidates cached target queries", async () => {
    const a = await addBrand("a");
    const l = await addLine("a1", a.id);
    const q = { populate: { product_lines: true } };

    const first = await reg.findCached("brand", q);
    expect(lines(first.data[0])).toEqual(["a1"]);
    // Served from cache: a raw write (no invalidation) is invisible.
    sqlite.prepare("UPDATE entries SET slug='sneaky' WHERE id=?").run(l.id);
    expect(lines((await reg.findCached("brand", q)).data[0])).toEqual(["a1"]);

    // A registry write to the source collection must bust it.
    await reg.service.upsertEntry("product_line", {
      id: l.id,
      slug: "a1-renamed",
      status: "published",
      data: { name: "x" },
    });
    expect(lines((await reg.findCached("brand", q)).data[0])).toEqual([
      "a1-renamed",
    ]);
  });

  it("adding a source entry invalidates, and plain brand queries are unaffected", async () => {
    const a = await addBrand("a");
    const q = { populate: { product_lines: true } };
    expect(lines((await reg.findCached("brand", q)).data[0])).toEqual([]);
    await addLine("new", a.id);
    expect(lines((await reg.findCached("brand", q)).data[0])).toEqual(["new"]);
  });
});
