import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Route wiring: the specs endpoints ask the service which ids
 * are public and 404 / drop the rest. The visibility SQL itself is
 * covered in attributes/public-specs.integration.node.test.ts.
 */
const service = {
  publicEntityIds: vi.fn(),
  datasheet: vi.fn(async () => []),
  compare: vi.fn(async (_t: string, ids: string[]) => ({
    entityIds: ids,
    rows: [],
  })),
  facet: vi.fn(async () => []),
};

vi.mock("$lib/server/api-auth", () => ({
  authenticate: async () => ({ ok: true, key: { scopes: ["*:read"] } }),
  hasScope: () => true,
  apiCacheHeaders: (n: number) => ({
    "cache-control": `private, max-age=${n}`,
    vary: "Authorization",
  }),
}));
vi.mock("$lib/server/content/attributes", () => ({
  createAttributeService: () => service,
}));

const { GET: datasheet } = await import("./[entityType]/[entityId]/+server");
const { GET: compare } = await import("./compare/+server");
const { GET: facet } = await import("./facet/[attributeKey]/+server");

function event(path: string, params: Record<string, string> = {}) {
  return {
    url: new URL(`https://www.example.com${path}`),
    params,
    request: new Request(`https://www.example.com${path}`),
    locals: { content: {} },
    platform: { env: {} },
  } as never;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("public specs only expose published / active entities", () => {
  it("datasheet 404s for a draft or inactive entity", async () => {
    service.publicEntityIds.mockResolvedValue([]);
    const res = await datasheet(
      event("/api/public/specs/entry/e_draft", {
        entityType: "entry",
        entityId: "e_draft",
      }),
    );
    expect(res.status).toBe(404);
    expect(service.publicEntityIds).toHaveBeenCalledWith("entry", ["e_draft"]);
    expect(service.datasheet).not.toHaveBeenCalled();
  });

  it("datasheet serves a published entity", async () => {
    service.publicEntityIds.mockResolvedValue(["e_pub"]);
    const res = await datasheet(
      event("/api/public/specs/entry/e_pub", {
        entityType: "entry",
        entityId: "e_pub",
      }),
    );
    expect(res.status).toBe(200);
  });

  it("compare drops hidden ids, and 404s when none are left", async () => {
    service.publicEntityIds.mockResolvedValue(["a"]);
    const res = await compare(
      event("/api/public/specs/compare?type=entry&ids=a,draft"),
    );
    expect(res.status).toBe(200);
    expect(service.compare).toHaveBeenCalledWith("entry", ["a"], undefined);
    expect(
      ((await res.json()) as { data: { entityIds: string[] } }).data.entityIds,
    ).toEqual(["a"]);

    service.publicEntityIds.mockResolvedValue([]);
    const none = await compare(
      event("/api/public/specs/compare?type=entry&ids=draft"),
    );
    expect(none.status).toBe(404);
  });

  it("facet asks for public entities only", async () => {
    const res = await facet(
      event("/api/public/specs/facet/size_ml?min=1", {
        attributeKey: "size_ml",
      }),
    );
    expect(res.status).toBe(200);
    expect(service.facet).toHaveBeenCalledWith(
      "size_ml",
      expect.anything(),
      expect.objectContaining({ publicOnly: true }),
    );
  });
});
