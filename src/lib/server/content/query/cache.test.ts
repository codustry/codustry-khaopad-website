import { describe, expect, it } from "vitest";
import { hashKey, QueryCache } from "./cache";
import type { FindResult } from "./types";

/** Minimal in-memory KV: enough for QueryCache's get/put. */
function memoryKv() {
  const store = new Map<string, string>();
  const kv = {
    get: async (key: string, type?: string) => {
      const v = store.get(key);
      if (v === undefined) return null;
      return type === "json" ? JSON.parse(v) : v;
    },
    put: async (key: string, value: string) => {
      store.set(key, value);
    },
  } as unknown as KVNamespace;
  return { kv, store };
}

const result = (ids: string[]): FindResult =>
  ({
    data: ids.map((id) => ({ id })),
    meta: { page: 1, limit: 25, total: ids.length },
  }) as unknown as FindResult;

describe("query cache keys", () => {
  it("hashKey is SHA-256 hex", async () => {
    expect(await hashKey("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });

  it("a caller-chosen query shape cannot share another query's entry", async () => {
    // With a 32-bit key, a filter value could be searched out so that
    // this shape's key equalled the plain query's, planting `[]` for it.
    const { kv, store } = memoryKv();
    const cache = new QueryCache(kv);
    const planted = {
      sort: ["slug"],
      filters: { slug: { $eq: "qdkzabaa" } },
      page: 1,
    };
    const victim = { sort: ["slug"], page: 1 };

    await cache.set("tags", planted, ["tags"], result([]));
    expect(await cache.get("tags", victim, ["tags"])).toBeNull();

    await cache.set("tags", victim, ["tags"], result(["a", "b"]));
    expect(store.size).toBe(2);
    expect(await cache.get("tags", victim, ["tags"])).toEqual(
      result(["a", "b"]),
    );
    expect(await cache.get("tags", planted, ["tags"])).toEqual(result([]));
  });

  it("key order in the query does not change the key", async () => {
    const { kv, store } = memoryKv();
    const cache = new QueryCache(kv);
    await cache.set("tags", { sort: ["slug"], page: 2 }, ["tags"], result([]));
    await cache.set("tags", { page: 2, sort: ["slug"] }, ["tags"], result([]));
    expect(store.size).toBe(1);
    const [key] = store.keys();
    expect(key).toMatch(/^q:tags:[0-9a-f]{64}$/);
  });

  it("a generation bump moves the key", async () => {
    const { kv } = memoryKv();
    const cache = new QueryCache(kv);
    await cache.set("tags", { page: 1 }, ["tags"], result(["a"]));
    await cache.invalidate("tags");
    expect(await cache.get("tags", { page: 1 }, ["tags"])).toBeNull();
  });
});
