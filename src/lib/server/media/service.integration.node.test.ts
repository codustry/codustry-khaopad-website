import Database from "better-sqlite3";
import { readFileSync, readdirSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { R2MediaService } from "./index";
import { GET, DELETE } from "../../../routes/api/media/[id]/+server";

/**
 * R2MediaService + /api/media/[id] against real SQLite (migration chain
 * replayed) with a thin D1 shim and an in-memory R2 fake.
 * Pins: default keys/URLs unchanged, prefix, CDN base URL, and that
 * serve/delete use the key STORED on the row.
 */
const MIGRATIONS_DIR = new URL("../../../../drizzle", import.meta.url).pathname;

function d1Shim(sqlite: Database.Database): D1Database {
  const mk = (sql: string, params: unknown[] = []) => {
    const stmt = sqlite.prepare(sql);
    return {
      bind: (...p: unknown[]) => mk(sql, p),
      run: async () => {
        const r = stmt.run(...(params as []));
        return { success: true, meta: { changes: r.changes }, results: [] };
      },
      all: async () => ({
        success: true,
        results: stmt.reader ? stmt.all(...(params as [])) : [],
      }),
      raw: async () => (stmt.reader ? stmt.raw().all(...(params as [])) : []),
      first: async () => stmt.get(...(params as [])) ?? null,
    };
  };
  return { prepare: (sql: string) => mk(sql) } as unknown as D1Database;
}

function fakeBucket() {
  const store = new Map<string, Uint8Array>();
  const deleted: string[] = [];
  const bucket = {
    put: async (k: string, v: ArrayBuffer) => {
      store.set(k, new Uint8Array(v));
    },
    get: async (k: string) =>
      store.has(k)
        ? { body: new Blob([store.get(k)! as unknown as BlobPart]).stream() }
        : null,
    delete: async (k: string) => {
      deleted.push(k);
      store.delete(k);
    },
  };
  return { bucket: bucket as unknown as R2Bucket, store, deleted };
}

let sqlite: Database.Database;
const data = new TextEncoder().encode("hello").buffer as ArrayBuffer;

beforeEach(() => {
  sqlite = new Database(":memory:");
  for (const f of readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith(".sql"))
    .sort()) {
    const sql = readFileSync(`${MIGRATIONS_DIR}/${f}`, "utf8");
    for (const s of sql.split("--> statement-breakpoint")) {
      if (s.trim()) sqlite.exec(s.trim());
    }
  }
});

const upload = (svc: R2MediaService) =>
  svc.upload({ filename: "a.png", mimeType: "image/png", data });

describe("R2MediaService keys and URLs", () => {
  it("default: key media/<id>/<file>, URL under /api/media, no CDN", async () => {
    const { bucket, store } = fakeBucket();
    const svc = new R2MediaService(
      d1Shim(sqlite),
      bucket,
      "https://x.test/api/media",
    );
    const rec = await upload(svc);
    expect(rec.r2Key).toBe(`media/${rec.id}/a.png`);
    expect(store.has(rec.r2Key)).toBe(true);
    expect(svc.getCdnUrl(rec.r2Key)).toBeNull();
    expect(svc.getPublicUrl(rec.r2Key)).toBe(
      `https://x.test/api/media/${rec.r2Key}`,
    );
  });

  it("prefix + CDN base (trailing slash trimmed) produce the CDN URL", async () => {
    const { bucket, store } = fakeBucket();
    const svc = new R2MediaService(
      d1Shim(sqlite),
      bucket,
      "https://x.test/api/media",
      undefined,
      { keyPrefix: "website", cdnBaseUrl: "https://cdn.kinetic.co.th/" },
    );
    const rec = await upload(svc);
    expect(rec.r2Key).toBe(`website/media/${rec.id}/a.png`);
    expect(store.has(rec.r2Key)).toBe(true);
    expect(svc.getPublicUrl(rec.r2Key)).toBe(
      `https://cdn.kinetic.co.th/website/media/${rec.id}/a.png`,
    );
  });
});

describe("/api/media/[id] uses the stored key", () => {
  const legacyKey = "media/legacy1/old.png";

  const seedLegacy = (store: Map<string, Uint8Array>) => {
    store.set(legacyKey, new TextEncoder().encode("old"));
    sqlite
      .prepare(
        `INSERT INTO media (id, filename, r2_key, mime_type, size, created_at) VALUES (?,?,?,?,?,?)`,
      )
      .run(
        "legacy1",
        "old.png",
        legacyKey,
        "image/png",
        3,
        "2024-01-01T00:00:00Z",
      );
  };

  it("serves and deletes a legacy row even with a prefix configured", async () => {
    const { bucket, store, deleted } = fakeBucket();
    const svc = new R2MediaService(
      d1Shim(sqlite),
      bucket,
      "/api/media",
      undefined,
      {
        keyPrefix: "website/",
      },
    );
    seedLegacy(store);

    const res = await GET({
      locals: { media: svc },
      params: { id: "legacy1" },
      setHeaders: () => {},
    } as never);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("old");

    const del = await DELETE({
      locals: { media: svc, user: { role: "super_admin" } },
      params: { id: "legacy1" },
    } as never);
    expect(del.status).toBe(204);
    expect(deleted).toEqual([legacyKey]);
  });

  it("with a CDN base, GET 302s to base + stored key (old links still work)", async () => {
    const { bucket, store } = fakeBucket();
    const svc = new R2MediaService(
      d1Shim(sqlite),
      bucket,
      "/api/media",
      undefined,
      {
        keyPrefix: "website/",
        cdnBaseUrl: "https://cdn.kinetic.co.th",
      },
    );
    seedLegacy(store);
    const res = await GET({
      locals: { media: svc },
      params: { id: "legacy1" },
      setHeaders: () => {},
    } as never);
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(
      `https://cdn.kinetic.co.th/${legacyKey}`,
    );
  });
});
