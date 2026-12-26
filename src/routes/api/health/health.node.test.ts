import { describe, expect, it } from "vitest";
import { GET } from "./+server";

function platform(ok: boolean) {
  const fail = () => {
    throw new Error("down");
  };
  return {
    env: {
      DB: { prepare: () => ({ first: ok ? async () => 1 : fail }) },
      MEDIA_BUCKET: {
        head: async () => null,
        list: async () => ({ objects: [] }),
      },
      CONTENT_CACHE: { get: async () => null },
    },
  };
}

type Body = {
  ok: boolean;
  bindings: Record<string, unknown>;
  plugins?: string[];
  features?: { shop: boolean };
};

async function call(query: string, ok: boolean, settings?: () => unknown) {
  const res = (await GET({
    platform: platform(ok),
    url: new URL(`https://s.example/api/health${query}`),
    locals: settings
      ? { content: { getSettings: async () => settings() } }
      : {},
  } as never)) as Response;
  return { status: res.status, body: (await res.json()) as Body };
}

describe("GET /api/health", () => {
  it("returns 200 with ok:false when a binding fails (default)", async () => {
    const r = await call("", false);
    expect(r.status).toBe(200);
    expect(r.body.ok).toBe(false);
  });

  it("returns 503 in strict mode when a binding fails", async () => {
    expect((await call("?strict=1", false)).status).toBe(503);
    expect((await call("?strict=true", false)).status).toBe(503);
  });

  it("returns 200 in strict mode when everything is reachable", async () => {
    const r = await call("?strict=1", true);
    expect(r.status).toBe(200);
    expect(r.body.ok).toBe(true);
  });

  it("keeps the existing fields (backward compatible)", async () => {
    const r = await call("", true, () => ({}));
    expect(Object.keys(r.body)).toEqual(
      expect.arrayContaining(["ok", "timestamp", "bindings"]),
    );
    expect(Object.keys(r.body.bindings).sort()).toEqual(["d1", "kv", "r2"]);
  });

  it("reports the site type: a store", async () => {
    const r = await call("", true, () => ({
      enabledPlugins: ["shop", "hello"],
    }));
    expect(r.body.plugins).toEqual(["shop", "hello"]);
    expect(r.body.features).toEqual({ shop: true });
  });

  it("reports the site type: a company site (shop off)", async () => {
    const r = await call("", true, () => ({ enabledPlugins: [] }));
    expect(r.body.plugins).toEqual([]);
    expect(r.body.features).toEqual({ shop: false });
  });

  it("lists only known optional plugin slugs, nothing else from settings", async () => {
    const r = await call("", true, () => ({
      enabledPlugins: ["shop", "../etc", "unknown-plugin"],
      resendKey: "re_secret",
      siteName: "Acme",
    }));
    expect(r.body.plugins).toEqual(["shop"]);
    expect(JSON.stringify(r.body)).not.toMatch(/re_secret|Acme/);
  });

  it("a settings read that fails reports nothing enabled, and never throws", async () => {
    const r = await call("?strict=1", true, () => {
      throw new Error("D1 down");
    });
    expect(r.status).toBe(200);
    expect(r.body.features).toEqual({ shop: false });
  });
});
