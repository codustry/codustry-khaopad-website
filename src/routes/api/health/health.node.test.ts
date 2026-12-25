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

async function call(query: string, ok: boolean) {
  const res = (await GET({
    platform: platform(ok),
    url: new URL(`https://s.example/api/health${query}`),
  } as never)) as Response;
  return { status: res.status, body: (await res.json()) as { ok: boolean } };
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
});
