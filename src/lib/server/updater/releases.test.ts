import { describe, expect, it, vi } from "vitest";
import {
  getReleaseFeed,
  isOfferedRelease,
  newerReleases,
  normalizeReleases,
  type ReleaseFeed,
} from "./releases";

const raw = [
  {
    tag_name: "v4.8.0",
    name: "v4.8.0 — big",
    body: "notes 4.8",
    html_url: "https://github.com/codustry/khaopad/releases/tag/v4.8.0",
    published_at: "2026-12-20T00:00:00Z",
  },
  {
    tag_name: "v4.7.0",
    name: "",
    body: null,
    html_url: "https://evil.example/x",
  },
  { tag_name: "v4.9.0", draft: true },
  { tag_name: "v5.0.0-rc.1", prerelease: false },
  { tag_name: "v5.0.0", prerelease: true },
  { tag_name: "v4.6.1", name: "current" },
];

function kvStub() {
  const store = new Map<string, string>();
  const puts: { key: string; ttl?: number }[] = [];
  return {
    store,
    puts,
    kv: {
      get: vi.fn(async (key: string) => {
        const v = store.get(key);
        return v ? JSON.parse(v) : null;
      }),
      put: vi.fn(
        async (
          key: string,
          value: string,
          opts?: { expirationTtl?: number },
        ) => {
          store.set(key, value);
          puts.push({ key, ttl: opts?.expirationTtl });
        },
      ),
    } as unknown as KVNamespace,
  };
}

describe("normalizeReleases", () => {
  it("keeps published final releases and pins links to the engine repo", () => {
    const out = normalizeReleases(raw);
    expect(out.map((r) => r.tag)).toEqual(["v4.8.0", "v4.7.0", "v4.6.1"]);
    expect(out[1]!.name).toBe("v4.7.0");
    expect(out[1]!.body).toBe("");
    expect(out[1]!.url).toBe(
      "https://github.com/codustry/khaopad/releases/tag/v4.7.0",
    );
  });

  it("returns [] for a non-array", () => {
    expect(normalizeReleases({ message: "rate limited" })).toEqual([]);
  });
});

describe("getReleaseFeed", () => {
  it("fetches once and serves later calls from KV for a day", async () => {
    const { kv, puts } = kvStub();
    const fetchFn = vi.fn(async () => new Response(JSON.stringify(raw)));
    const a = await getReleaseFeed(kv, fetchFn as unknown as typeof fetch);
    const b = await getReleaseFeed(kv, fetchFn as unknown as typeof fetch);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(b).toEqual(a);
    expect(puts[0]!.ttl).toBe(86400);
    const [url, init] = fetchFn.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe(
      "https://api.github.com/repos/codustry/khaopad/releases?per_page=30",
    );
    expect(
      (init.headers as Record<string, string>).authorization,
    ).toBeUndefined();
  });

  it("caches a failure for an hour only", async () => {
    const { kv, puts } = kvStub();
    const feed = await getReleaseFeed(
      kv,
      (async () =>
        new Response("", { status: 403 })) as unknown as typeof fetch,
    );
    expect(feed.error).toContain("403");
    expect(feed.releases).toEqual([]);
    expect(puts[0]!.ttl).toBe(3600);
  });
});

describe("newerReleases / isOfferedRelease", () => {
  const feed: ReleaseFeed = {
    releases: normalizeReleases(raw),
    checkedAt: "",
    error: null,
  };

  it("lists only releases newer than the current version, newest first", () => {
    expect(newerReleases(feed, "4.6.1").map((r) => r.tag)).toEqual([
      "v4.8.0",
      "v4.7.0",
    ]);
    expect(newerReleases(feed, "4.8.0")).toEqual([]);
  });

  it("offers only an existing, newer, valid release tag", () => {
    expect(isOfferedRelease(feed, "v4.8.0", "4.6.1")).toBe(true);
    expect(isOfferedRelease(feed, "v4.6.1", "4.6.1")).toBe(false); // not newer
    expect(isOfferedRelease(feed, "v4.9.0", "4.6.1")).toBe(false); // draft
    expect(isOfferedRelease(feed, "v9.9.9", "4.6.1")).toBe(false); // no such release
    expect(isOfferedRelease(feed, "v4.8.0;id", "4.6.1")).toBe(false);
  });
});
