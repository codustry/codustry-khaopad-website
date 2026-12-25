/**
 * Admin API v1, promotions and codes, end to end: real migrations
 * (better-sqlite3), real route handlers, real auth / scope / idempotency
 * code. Every request body is a contract fixture, and every response is
 * compared with its fixture (only generated ids and timestamps differ),
 * so the fixtures in contracts/connectors/fixtures/ are what the server
 * really answers.
 */
import Database from "better-sqlite3";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { d1Shim, migratedDatabase } from "$lib/server/testing/sqlite-d1";
import {
  finalizeRedemption,
  reserveRedemption,
} from "$plugins/shop/discount-service";
import { OrderService } from "$plugins/shop/order-service";
import { upsertPromotion } from "$lib/server/admin-api/discounts";
import { eventV1Body } from "$lib/server/webhooks/event-v1";
import {
  validateDiscountEvent,
  validateRedemption,
} from "$lib/server/connectors/promotions-contract";
import { GET as listRoute } from "../../../routes/api/v1/admin/discounts/+server";
import { GET as getRoute } from "../../../routes/api/v1/admin/discounts/[id]/+server";
import { GET as usageRoute } from "../../../routes/api/v1/admin/discounts/[id]/usage/+server";
import {
  GET as getExternalRoute,
  PUT as putRoute,
} from "../../../routes/api/v1/admin/discounts/by-external/[external_id]/+server";
import { POST as codesRoute } from "../../../routes/api/v1/admin/discounts/by-external/[external_id]/codes/+server";
import { POST as disableRoute } from "../../../routes/api/v1/admin/discounts/by-external/[external_id]/codes/disable/+server";
import { POST as statusRoute } from "../../../routes/api/v1/admin/discounts/by-external/[external_id]/status/+server";
import { GET as feedRoute } from "../../../routes/api/v1/admin/discount-redemptions/+server";
import { GET as collectionsRoute } from "../../../routes/api/v1/admin/collections/+server";

const FIXTURES = new URL(
  "../../../../contracts/connectors/fixtures/",
  import.meta.url,
).pathname;
const fixture = (name: string) =>
  JSON.parse(readFileSync(FIXTURES + name, "utf8"));

let sqlite: Database.Database;
let d1: D1Database;
let n = 0;
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- response JSON is checked by assertions
type Json = Record<string, any>;
type Handler = (event: never) => Promise<Response> | Response;

function seedKey(scopes: string[]) {
  const raw = `kp_live_disc${++n}_${"x".repeat(30)}`;
  sqlite
    .prepare(
      `INSERT INTO api_keys (id, label, key_hash, prefix, scopes, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(
      `key${n}`,
      `Key ${n}`,
      sha(raw),
      raw.slice(0, 12),
      JSON.stringify(scopes),
      new Date().toISOString(),
    );
  return raw;
}

/** A connector owning the key, so rows get `source = connector:<id>`. */
function seedConnector(id: string, keyRaw: string) {
  const keyId = sqlite
    .prepare(`SELECT id FROM api_keys WHERE key_hash = ?`)
    .get(sha(keyRaw)) as { id: string };
  sqlite
    .prepare(
      `INSERT INTO connectors (id, kind, status, capabilities, config, secret_refs, api_key_id, created_at, updated_at)
       VALUES (?, 'tonbab', 'active', '[]', '{}', '[]', ?, '2026-12-01', '2026-12-01')`,
    )
    .run(id, keyId.id);
}

function seedVariant(id: string, sku: string, price = 35000) {
  sqlite
    .prepare(
      `INSERT OR IGNORE INTO shop_products (id, slug, status, created_at, updated_at)
       VALUES ('prd_1', 'p1', 'active', '2026-12-01', '2026-12-01')`,
    )
    .run();
  sqlite
    .prepare(
      `INSERT INTO shop_product_variants (id, product_id, sku, status, title_cached, price_satang)
       VALUES (?, 'prd_1', ?, 'active', ?, ?)`,
    )
    .run(id, sku, sku, price);
}

function seedOrder(id: string, number: string, financial = "pending") {
  sqlite
    .prepare(
      `INSERT INTO shop_orders (id, order_number, email, status, financial_status, channel,
         subtotal_satang, shipping_satang, total_satang, tax_mode, provider_name,
         shipping_address_json, created_at, updated_at)
       VALUES (?, ?, 'a@example.com', ?, ?, 'online_store', 150000, 0, 150000, 'inclusive', 'beam',
         ?, '2026-12-25T10:00:00.000Z', '2026-12-25T10:00:00.000Z')`,
    )
    .run(
      id,
      number,
      financial === "pending" ? "pending" : "paid",
      financial,
      JSON.stringify({ name: "A", phone: "+66812345678" }),
    );
}

async function call(
  handler: Handler,
  opts: {
    key: string;
    method?: string;
    path?: string;
    params?: Record<string, string>;
    body?: unknown;
    idem?: string;
    query?: string;
  },
) {
  const headers = new Headers({
    "content-type": "application/json",
    authorization: `Bearer ${opts.key}`,
  });
  if (opts.idem) headers.set("idempotency-key", opts.idem);
  const url = new URL(
    `https://shop.example.com${opts.path ?? "/api/v1/admin/discounts"}${opts.query ?? ""}`,
  );
  const res = await handler({
    request: new Request(url, {
      method: opts.method ?? "GET",
      headers,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    }),
    url,
    params: opts.params ?? {},
    platform: { env: { DB: d1 } },
    locals: { content: { listWebhooksByEvent: async () => [] } },
  } as never);
  const text = await res.text();
  return {
    status: res.status,
    headers: res.headers,
    body: (text ? JSON.parse(text) : null) as Json,
  };
}

const EXT = "prm_01JGWP";
const extParams = { external_id: EXT };
const extPath = (rest = "") =>
  `/api/v1/admin/discounts/by-external/${EXT}${rest}`;

/** Replace every generated id in `actual` with the fixture's, by path. */
function withIds(actual: Json, expected: Json, keys: string[]): Json {
  const out: Json = Array.isArray(actual) ? [...actual] : { ...actual };
  for (const k of Object.keys(out)) {
    if (keys.includes(k) && expected?.[k] !== undefined) out[k] = expected[k];
    else if (out[k] && typeof out[k] === "object")
      out[k] = withIds(out[k], expected?.[k], keys);
  }
  return out;
}

let writer: string;
let reader: string;

beforeEach(() => {
  sqlite = migratedDatabase();
  d1 = d1Shim(sqlite);
  writer = seedKey(["discounts:read", "discounts:write", "customers:read"]);
  seedConnector("con_tonbab_8f3k2", writer);
  reader = seedKey(["discounts:read"]);
});

async function putGwp(
  idem = "prm_01JGWP:v3",
  body = fixture("discounts.put.request.json"),
) {
  return call(putRoute, {
    key: writer,
    method: "PUT",
    path: extPath(),
    params: extParams,
    body,
    idem,
  });
}

describe("PUT /discounts/by-external/{external_id}", () => {
  it("needs discounts:write; GET needs discounts:read", async () => {
    const res = await call(putRoute, {
      key: reader,
      method: "PUT",
      path: extPath(),
      params: extParams,
      body: fixture("discounts.put.request.json"),
      idem: "k1",
    });
    expect(res.status).toBe(403);
    expect(res.body.error).toMatchObject({
      code: "insufficient_scope",
      details: { required: "discounts:write" },
    });
    const none = seedKey(["orders:read"]);
    const list = await call(listRoute, { key: none });
    expect(list.status).toBe(403);
    expect(list.body.error.details.required).toBe("discounts:read");
  });

  it("422 unsupported_feature when the gift SKU is missing, exactly the fixture; nothing written", async () => {
    const res = await putGwp();
    expect(res.status).toBe(422);
    const fx = fixture("discounts.put.unsupported.response.json");
    expect({
      error: { ...res.body.error, request_id: fx.error.request_id },
    }).toEqual(fx);
    expect(
      sqlite.prepare(`SELECT COUNT(*) AS n FROM shop_discount_codes`).get(),
    ).toEqual({ n: 0 });
  });

  it("creates the promotion (fixture response), then a stale version is not applied (fixture), replays are idempotent", async () => {
    seedVariant("var_m5", "MINI-5ML");
    const res = await putGwp();
    expect(res.status).toBe(200);
    const fx = fixture("discounts.put.response.json");
    expect({ ...res.body, id: fx.id }).toEqual(fx);
    expect(res.body.id).toMatch(/^dsc_/);

    // Same Idempotency-Key and body: the stored answer, marked replayed.
    const replay = await putGwp();
    expect(replay.body).toEqual(res.body);
    expect(replay.headers.get("idempotent-replayed")).toBe("true");

    // Same version under a new key: not applied.
    const stale = await putGwp("prm_01JGWP:v3-again");
    const sfx = fixture("discounts.put.stale.response.json");
    expect({ ...stale.body, id: sfx.id }).toEqual(sfx);

    const row = sqlite
      .prepare(
        `SELECT engine_version, type, discount_class, method, code, source, external_id,
                external_version, status, active, redemption_scope, code_set_kind,
                code_expiry_days, max_per_customer, min_order_satang
         FROM shop_discount_codes`,
      )
      .get() as Json;
    expect(row).toMatchObject({
      engine_version: 2,
      type: "gift_with_purchase",
      discount_class: "product",
      method: "code",
      source: "connector:con_tonbab_8f3k2",
      external_id: EXT,
      external_version: 3,
      status: "active",
      active: 1,
      redemption_scope: "global",
      code_set_kind: "unique",
      code_expiry_days: 7,
      max_per_customer: 1,
      min_order_satang: 150000,
    });
    expect(row.code).toMatch(/^SET-/);

    // A newer version is applied and can change the status.
    const v4 = {
      ...fixture("discounts.put.request.json"),
      version: 4,
      status: "paused",
    };
    const upd = await putGwp("prm_01JGWP:v4", v4);
    expect(upd.body).toMatchObject({
      applied: true,
      version: 4,
      status: "paused",
    });
    expect(
      sqlite.prepare(`SELECT active, status FROM shop_discount_codes`).get(),
    ).toEqual({ active: 0, status: "paused" });
  });

  it("400 with every validation error; external_id is checked", async () => {
    const res = await putGwp("bad1", { version: 1, title: "x" });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("invalid_request");
    expect(res.body.error.details.errors.length).toBeGreaterThan(1);
    const badId = await call(putRoute, {
      key: writer,
      method: "PUT",
      path: "/api/v1/admin/discounts/by-external/x y",
      params: { external_id: "x y" },
      body: fixture("discounts.put.request.json"),
      idem: "bad2",
    });
    expect(badId.status).toBe(400);
  });

  it("a shared code becomes a redeem code; a code another promotion uses is a 409", async () => {
    seedVariant("var_t", "TEE-L-BLK", 45000);
    const list = fixture("discounts.list.json");
    const shared = { ...list.data[0] };
    for (const k of [
      "id",
      "external_id",
      "source",
      "paused_locally",
      "counts",
      "created_at",
      "updated_at",
    ])
      delete shared[k];
    const res = await call(putRoute, {
      key: writer,
      method: "PUT",
      path: "/api/v1/admin/discounts/by-external/prm_new20",
      params: { external_id: "prm_new20" },
      body: { ...shared, version: 1 },
      idem: "n1",
    });
    expect(res.status).toBe(200);
    // The collection isn't on this site: a warning, still applied.
    expect(res.body.warnings.map((w: Json) => w.code)).toEqual([
      "collection_not_found",
    ]);
    expect(
      sqlite
        .prepare(
          `SELECT code, max_uses, status FROM shop_discount_redeem_codes WHERE discount_id = ?`,
        )
        .all(res.body.id),
    ).toEqual([{ code: "NEW20", max_uses: null, status: "active" }]);

    // Another external id claiming the same text is refused.
    const clash = await call(putRoute, {
      key: writer,
      method: "PUT",
      path: "/api/v1/admin/discounts/by-external/prm_other",
      params: { external_id: "prm_other" },
      body: { ...shared, version: 1 },
      idem: "n2",
    });
    expect(clash.status).toBe(409);
    expect(clash.body.error.details.reason).toBe("code_taken");

    // GET round-trips the neutral shape exactly as sent.
    const got = await call(getExternalRoute, {
      key: writer,
      path: "/api/v1/admin/discounts/by-external/prm_new20",
      params: { external_id: "prm_new20" },
    });
    const { version, ...sent } = { ...shared, version: 1 };
    expect(got.body).toMatchObject({ ...sent, external_id: "prm_new20" });
    expect(got.body.version).toBe(version);
  });
});

describe("upsert edge cases (review fixes)", () => {
  function sharedBody(version: number, extra: Json = {}) {
    const list = fixture("discounts.list.json");
    const b = { ...list.data[0] };
    for (const k of [
      "id",
      "external_id",
      "source",
      "paused_locally",
      "counts",
      "created_at",
      "updated_at",
    ])
      delete b[k];
    return { ...b, version, ...extra };
  }
  const put = (ext: string, body: Json, idem: string) =>
    call(putRoute, {
      key: writer,
      method: "PUT",
      path: `/api/v1/admin/discounts/by-external/${ext}`,
      params: { external_id: ext },
      body,
      idem,
    });
  const sharedStatus = (id: string) =>
    sqlite
      .prepare(
        `SELECT code, status FROM shop_discount_redeem_codes WHERE discount_id = ? AND batch_id = 'shared'`,
      )
      .all(id);

  it("shared code -> unique codes disables the old shared code", async () => {
    const a = await put("prm_sw1", sharedBody(1), "s1");
    expect(a.status).toBe(200);
    expect(sharedStatus(a.body.id)).toEqual([
      { code: "NEW20", status: "active" },
    ]);
    const b = await put(
      "prm_sw1",
      sharedBody(2, {
        code_set: { kind: "unique", unique: { max_uses_per_code: 1 } },
      }),
      "s2",
    );
    expect(b.status).toBe(200);
    expect(b.body.applied).toBe(true);
    expect(sharedStatus(a.body.id)).toEqual([
      { code: "NEW20", status: "disabled" },
    ]);
  });

  it("code -> automatic disables the old shared code", async () => {
    const a = await put("prm_sw2", sharedBody(1), "a1");
    const { code_set: _cs, ...rest } = sharedBody(2);
    const b = await put("prm_sw2", { ...rest, method: "automatic" }, "a2");
    expect(b.status).toBe(200);
    expect(sharedStatus(a.body.id)).toEqual([
      { code: "NEW20", status: "disabled" },
    ]);
  });

  function autoBody(version: number) {
    const { code_set: _cs, ...rest } = sharedBody(version);
    return { ...rest, method: "automatic" };
  }
  const writerId = () =>
    (
      sqlite
        .prepare(`SELECT id FROM api_keys WHERE prefix = ?`)
        .get(writer.slice(0, 12)) as { id: string }
    ).id;

  /** A D1 whose first statement matching `re` runs `before` first: a
   * concurrent request landing between our read and our write. */
  function racingD1(re: RegExp, before: () => void): D1Database {
    let fired = false;
    return new Proxy(d1, {
      get(target, prop, recv) {
        if (prop !== "prepare") return Reflect.get(target, prop, recv);
        return (q: string) => {
          if (!fired && re.test(q)) {
            fired = true;
            before();
          }
          return target.prepare(q);
        };
      },
    }) as D1Database;
  }

  it("a newer version landing between read and write wins: ours is stale_version", async () => {
    await put("prm_race", sharedBody(1), "r1");
    const racing = racingD1(/^update "shop_discount_codes"/i, () =>
      sqlite
        .prepare(
          `UPDATE shop_discount_codes SET external_version = 9, title = 'Nine' WHERE external_id = 'prm_race'`,
        )
        .run(),
    );
    const res = await upsertPromotion(
      racing,
      { id: writerId() },
      "prm_race",
      sharedBody(2, { title: "Two" }),
    );
    expect(res.body).toMatchObject({
      applied: false,
      reason: "stale_version",
      version: 9,
    });
    expect(
      sqlite
        .prepare(
          `SELECT title, external_version FROM shop_discount_codes WHERE external_id = 'prm_race'`,
        )
        .get(),
    ).toEqual({ title: "Nine", external_version: 9 });
  });

  it("a create racing another create of the same external id is a 409, not a 500", async () => {
    const first = await put("prm_dup0", sharedBody(1), "d0");
    // Another request inserts the same (source, external_id) first.
    const racing = racingD1(/^insert into "shop_discount_codes"/i, () => {
      sqlite.exec(
        `CREATE TEMP TABLE race_row AS SELECT * FROM shop_discount_codes WHERE id = '${first.body.id}'`,
      );
      sqlite.exec(
        `UPDATE race_row SET id = 'dsc_other', code = 'DUPX', external_id = 'prm_dup'`,
      );
      sqlite.exec(`INSERT INTO shop_discount_codes SELECT * FROM race_row`);
    });
    await expect(
      upsertPromotion(racing, { id: writerId() }, "prm_dup", {
        ...autoBody(1),
      }),
    ).rejects.toMatchObject({
      status: 409,
      code: "conflict",
      details: { param: "external_id" },
    });
  });

  it("a % in the external id is a 400, not a 500 (params arrive decoded)", async () => {
    const res = await put("100%off", sharedBody(1), "p1");
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("invalid_request");
    const got = await call(getExternalRoute, {
      key: writer,
      path: "/api/v1/admin/discounts/by-external/x",
      params: { external_id: "50%" },
    });
    expect(got.status).toBe(400);
  });
});

describe("codes", () => {
  async function setup() {
    seedVariant("var_m5", "MINI-5ML");
    const up = await putGwp();
    // pcd_4 already exists (the fixture answers `exists` for it).
    const first = await call(codesRoute, {
      key: writer,
      method: "POST",
      path: extPath("/codes"),
      params: extParams,
      body: { codes: [fixture("discount-codes.post.request.json").codes[3]] },
      idem: "pre",
    });
    return {
      id: up.body.id as string,
      pcd4: first.body.results[0].id as string,
    };
  }

  it("adds a batch with per-item results, exactly the fixture", async () => {
    const { pcd4 } = await setup();
    const res = await call(codesRoute, {
      key: writer,
      method: "POST",
      path: extPath("/codes"),
      params: extParams,
      body: fixture("discount-codes.post.request.json"),
      idem: "pcb_77:1",
    });
    expect(res.status).toBe(200);
    const fx = fixture("discount-codes.post.response.json");
    expect(res.body.results[3].id).toBe(pcd4);
    expect(withIds(res.body, fx, ["id"])).toEqual(fx);

    const rows = sqlite
      .prepare(
        `SELECT code, external_ref, max_uses, customer_email, customer_phone, expires_at
         FROM shop_discount_redeem_codes ORDER BY external_ref`,
      )
      .all();
    expect(rows).toEqual([
      {
        code: "NY-7KQ2M9TA",
        external_ref: "pcd_1",
        max_uses: 1,
        customer_email: "a@example.com",
        customer_phone: null,
        expires_at: "2027-01-01T16:59:59.000Z",
      },
      {
        code: "NY-XH3PRW8C",
        external_ref: "pcd_2",
        max_uses: 1,
        customer_email: null,
        customer_phone: "+66812345678",
        expires_at: "2027-01-01T16:59:59.000Z",
      },
      expect.objectContaining({ code: "NY-4M8RT2WQ", external_ref: "pcd_4" }),
    ]);
  });

  it("applies the code set's defaults to a code sent without a limit or expiry", async () => {
    await setup();
    const now = Date.now();
    await call(codesRoute, {
      key: writer,
      method: "POST",
      path: extPath("/codes"),
      params: extParams,
      body: { codes: [{ code: "NY-DEFAULTS", external_ref: "pcd_9" }] },
      idem: "d1",
    });
    const row = sqlite
      .prepare(
        `SELECT max_uses, expires_at FROM shop_discount_redeem_codes WHERE external_ref = 'pcd_9'`,
      )
      .get() as Json;
    expect(row.max_uses).toBe(1);
    const days = (Date.parse(row.expires_at) - now) / 86_400_000;
    expect(days).toBeGreaterThan(6.99);
    expect(days).toBeLessThan(7.01);
  });

  it("refuses more than 500 codes and unknown promotions", async () => {
    await setup();
    const codes = Array.from({ length: 501 }, (_, i) => ({
      code: `NY-${String(i).padStart(6, "0")}`,
      external_ref: `x${i}`,
    }));
    const big = await call(codesRoute, {
      key: writer,
      method: "POST",
      path: extPath("/codes"),
      params: extParams,
      body: { codes },
      idem: "big",
    });
    expect(big.status).toBe(400);
    const missing = await call(codesRoute, {
      key: writer,
      method: "POST",
      path: "/api/v1/admin/discounts/by-external/nope/codes",
      params: { external_id: "nope" },
      body: { codes: [{ code: "NY-AAAA", external_ref: "z" }] },
      idem: "nope",
    });
    expect(missing.status).toBe(404);
  });

  it("disables codes (burn), exactly the fixture: held_by_order keeps the unpaid order's use", async () => {
    const { id } = await setup();
    await call(codesRoute, {
      key: writer,
      method: "POST",
      path: extPath("/codes"),
      params: extParams,
      body: fixture("discount-codes.post.request.json"),
      idem: "pcb_77:1",
    });
    const pcd1 = sqlite
      .prepare(
        `SELECT id FROM shop_discount_redeem_codes WHERE external_ref = 'pcd_1'`,
      )
      .get() as { id: string };
    seedOrder("ord_Gw7d2", "KHP-2026-00123");
    expect(
      await reserveRedemption(d1, {
        discountId: id,
        orderId: "ord_Gw7d2",
        userEmail: "a@example.com",
        redeemCodeId: pcd1.id,
        amountSatang: 35000,
      }),
    ).toBe(true);
    // pcd_4 is already disabled before the batch.
    await call(disableRoute, {
      key: writer,
      method: "POST",
      path: extPath("/codes/disable"),
      params: extParams,
      body: { codes: [{ external_ref: "pcd_4", reason: "expired" }] },
      idem: "pre-disable",
    });
    const res = await call(disableRoute, {
      key: writer,
      method: "POST",
      path: extPath("/codes/disable"),
      params: extParams,
      body: fixture("discount-codes.disable.request.json"),
      idem: "burn1",
    });
    expect(res.status).toBe(200);
    expect(res.body).toEqual(fixture("discount-codes.disable.response.json"));
    // The reservation survives; the code takes no new use.
    expect(
      sqlite
        .prepare(
          `SELECT status FROM shop_discount_redemptions WHERE order_id = 'ord_Gw7d2'`,
        )
        .get(),
    ).toEqual({ status: "reserved" });
    expect(
      sqlite
        .prepare(
          `SELECT status, disabled_reason FROM shop_discount_redeem_codes WHERE external_ref = 'pcd_1'`,
        )
        .get(),
    ).toEqual({ status: "disabled", disabled_reason: "used_elsewhere" });
  });

  it("status pauses the whole promotion, the fixture's shape", async () => {
    const { id } = await setup();
    const res = await call(statusRoute, {
      key: writer,
      method: "POST",
      path: extPath("/status"),
      params: extParams,
      body: fixture("discounts.status.request.json"),
      idem: "st1",
    });
    const fx = fixture("discounts.status.response.json");
    expect(res.body.id).toBe(id);
    expect({ ...res.body, id: fx.id, updated_at: fx.updated_at }).toEqual(fx);
    expect(
      sqlite.prepare(`SELECT active, status FROM shop_discount_codes`).get(),
    ).toEqual({ active: 0, status: "paused" });
  });
});

describe("reads: list, get, usage, redemption feed, collections", () => {
  it("list and get carry the fixture's keys; usage and the feed follow the uses", async () => {
    seedVariant("var_m5", "MINI-5ML");
    const up = await putGwp();
    const id = up.body.id as string;
    await call(codesRoute, {
      key: writer,
      method: "POST",
      path: extPath("/codes"),
      params: extParams,
      body: {
        codes: [
          { code: "NY-AAAA1111", external_ref: "c1", max_uses: 1 },
          { code: "NY-BBBB2222", external_ref: "c2", max_uses: 1 },
          { code: "NY-CCCC3333", external_ref: "c3", max_uses: 1 },
        ],
      },
      idem: "c",
    });
    const rc = (ref: string) =>
      (
        sqlite
          .prepare(
            `SELECT id FROM shop_discount_redeem_codes WHERE external_ref = ?`,
          )
          .get(ref) as { id: string }
      ).id;
    seedOrder("o_paid", "KHP-2026-00001");
    seedOrder("o_open", "KHP-2026-00002");
    seedOrder("o_gone", "KHP-2026-00003");
    for (const [order, ref] of [
      ["o_paid", "c1"],
      ["o_open", "c2"],
      ["o_gone", "c3"],
    ]) {
      await reserveRedemption(d1, {
        discountId: id,
        orderId: order,
        userEmail: `${order}@example.com`,
        redeemCodeId: rc(ref),
        amountSatang: 35000,
      });
    }
    await finalizeRedemption(d1, {
      discountId: id,
      orderId: "o_paid",
      amountSatang: 35000,
    });
    const events: Array<[string, Json]> = [];
    const svc = new OrderService(d1, {
      emitEvent: (e, p) => events.push([e, p]),
    });
    expect(
      await svc.markCancelled({ orderId: "o_gone", cause: "expired" }),
    ).toBe(true);
    // Contract §4: the release is announced with reason, in wire shape.
    expect(events.find(([e]) => e === "discount.released")).toBeTruthy();
    const released = events.find(([e]) => e === "discount.released")![1];
    const body = eventV1Body(
      "discount.released",
      "evt_x",
      "2026-12-25T00:00:00.000Z",
      released,
    );
    expect(validateDiscountEvent(body)).toEqual({ ok: true });
    expect(Object.keys(body.data).sort()).toEqual(
      Object.keys(fixture("webhook.discount.released.body.json").data).sort(),
    );
    expect(body.data).toMatchObject({
      external_id: EXT,
      code: "NY-CCCC3333",
      code_external_ref: "c3",
      order_number: "KHP-2026-00003",
      reason: "expired",
    });

    const list = await call(listRoute, { key: reader });
    expect(list.status).toBe(200);
    const fxList = fixture("discounts.list.json");
    expect(Object.keys(list.body)).toEqual(Object.keys(fxList));
    const gwp = list.body.data.find((d: Json) => d.id === id);
    expect(Object.keys(gwp)).toEqual(Object.keys(fxList.data[1]));
    const {
      id: _i,
      source: _s,
      counts: _c,
      created_at: _ca,
      updated_at: _ua,
      ...fxRest
    } = fxList.data[1];
    expect(gwp).toMatchObject(fxRest);
    expect(gwp.counts).toEqual({ reserved: 1, redeemed: 1, codes: 3 });

    const one = await call(getRoute, { key: reader, params: { id } });
    expect(one.body).toEqual(gwp);

    const usage = await call(usageRoute, { key: reader, params: { id } });
    expect(Object.keys(usage.body)).toEqual(
      Object.keys(fixture("discounts.usage.json")),
    );
    expect(usage.body).toMatchObject({
      discount_id: id,
      external_id: EXT,
      reserved: 1,
      redeemed: 1,
      released_30d: 1,
      discount_satang: 35000,
      orders: 2,
      by_code_status: { active: 2, used: 1, disabled: 0, expired: 0 },
    });

    // The feed shows every use, a released one too, oldest first.
    const feed = await call(feedRoute, {
      key: writer,
      path: "/api/v1/admin/discount-redemptions",
      query: "?updated_since=2026-01-01T00:00:00Z",
    });
    expect(feed.status).toBe(200);
    const fxFeed = fixture("discount-redemptions.list.json");
    expect(Object.keys(feed.body)).toEqual(Object.keys(fxFeed));
    for (const item of feed.body.data)
      expect(validateRedemption(item)).toEqual({ ok: true });
    expect(Object.keys(feed.body.data[0]).sort()).toEqual(
      Object.keys(fxFeed.data[0]).sort(),
    );
    const byOrder = Object.fromEntries(
      feed.body.data.map((r: Json) => [r.order_number, r]),
    );
    expect(byOrder["KHP-2026-00001"]).toMatchObject({
      status: "redeemed",
      amount_satang: 35000,
      code: "NY-AAAA1111",
      code_external_ref: "c1",
      discount_external_id: EXT,
      customer: { email: "a@example.com", phone: "+66812345678" },
    });
    expect(byOrder["KHP-2026-00002"].status).toBe("reserved");
    expect(byOrder["KHP-2026-00003"]).toMatchObject({
      status: "released",
      amount_satang: 0,
    });
    // Without customers:read there is no customer.
    const anon = await call(feedRoute, {
      key: reader,
      path: "/api/v1/admin/discount-redemptions",
    });
    expect(anon.body.data.every((r: Json) => r.customer === null)).toBe(true);
  });

  it("GET /collections lists ids, slugs, titles and product ids (products:read)", async () => {
    seedVariant("var_m5", "MINI-5ML");
    sqlite
      .prepare(
        `INSERT INTO shop_collections (id, slug, status, kind, created_at, updated_at)
         VALUES ('col_1', 'new-arrivals', 'active', 'manual', '2026-12-01', '2026-12-02')`,
      )
      .run();
    sqlite
      .prepare(
        `INSERT INTO shop_collection_localizations (collection_id, locale, title) VALUES ('col_1','en','New arrivals'), ('col_1','th','สินค้าใหม่')`,
      )
      .run();
    sqlite
      .prepare(
        `INSERT INTO shop_collection_products (collection_id, product_id, position) VALUES ('col_1','prd_1',0)`,
      )
      .run();
    const noScope = await call(collectionsRoute, { key: reader });
    expect(noScope.status).toBe(403);
    const key = seedKey(["products:read"]);
    const res = await call(collectionsRoute, { key });
    expect(res.body.data).toEqual([
      {
        id: "col_1",
        slug: "new-arrivals",
        title: "New arrivals",
        title_localizations: { en: "New arrivals", th: "สินค้าใหม่" },
        status: "active",
        product_ids: ["prd_1"],
        updated_at: "2026-12-02T00:00:00Z",
      },
    ]);
  });
});
