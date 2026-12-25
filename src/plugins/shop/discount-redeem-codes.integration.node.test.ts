/**
 * 0052 redeem codes, against real SQLite with the real migrations:
 *
 *   - backfill: every pre-0052 typed code is findable, an inactive one is
 *     disabled, and automatic sentinels never become codes;
 *   - the triggers keep a single-code promotion's redeem code in step
 *     with every writer (create, switch on/off);
 *   - lookup goes through shop_discount_redeem_codes only, so AUTO- and
 *     SET- sentinels are never found;
 *   - per-code usage limit, expiry (boundary) and customer binding (email
 *     any case, phone in any Thai format, user id) are enforced by
 *     validation AND inside the atomic reservation;
 *   - addRedeemCodes reports created / exists / code_taken / invalid.
 */
import Database from "better-sqlite3";
import { readFileSync, readdirSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { d1Shim, migratedDatabase } from "$lib/server/testing/sqlite-d1";
import {
  addRedeemCodes,
  createDiscount,
  finalizeRedemption,
  releaseRedemption,
  reserveRedemption,
  validateDiscount,
} from "./discount-service";

const MIGRATIONS_DIR = new URL("../../../drizzle", import.meta.url).pathname;
const D1_MIGRATION = "0052_discounts_v2_redeem_codes.sql";

function applyFiles(db: Database.Database, files: string[]) {
  for (const file of files) {
    const sql = readFileSync(`${MIGRATIONS_DIR}/${file}`, "utf8");
    for (const stmt of sql.split("--> statement-breakpoint")) {
      if (stmt.trim()) db.exec(stmt);
    }
  }
}

const CTX = { subtotalSatang: 100_000, shippingSatang: 5_000 };

let sqlite: Database.Database;
let d1: D1Database;

beforeEach(() => {
  sqlite = migratedDatabase();
  d1 = d1Shim(sqlite);
});

afterEach(() => {
  vi.useRealTimers();
});

function rc(code: string) {
  return sqlite
    .prepare(`SELECT * FROM shop_discount_redeem_codes WHERE code = ?`)
    .get(code) as Record<string, unknown> | undefined;
}

async function personalPromotion(extra: Record<string, unknown> = {}) {
  return createDiscount(d1, {
    codeSet: "unique",
    kind: "percent",
    valuePercent: 10,
    ...extra,
  });
}

describe("backfill (0052 applied over existing data)", () => {
  it("makes every typed code findable, disables inactive ones, skips automatics", async () => {
    const db = new Database(":memory:");
    db.pragma("foreign_keys = ON");
    const files = readdirSync(MIGRATIONS_DIR)
      .filter((f) => f.endsWith(".sql"))
      .sort();
    const idx = files.indexOf(D1_MIGRATION);
    expect(idx).toBeGreaterThan(0);
    applyFiles(db, files.slice(0, idx));

    const insert = db.prepare(
      `INSERT INTO shop_discount_codes
         (id, code, method, kind, value_percent, active, created_at, updated_at)
       VALUES (?, ?, ?, 'percent', 10, ?, '2026-01-01T00:00:00.000Z', '2026-01-02T00:00:00.000Z')`,
    );
    insert.run("d_live", "LIVE10", "code", 1);
    insert.run("d_off", "OFF10", "code", 0);
    insert.run("d_auto", "AUTO-ABCDEF1234", "automatic", 1);
    db.prepare(
      `INSERT INTO shop_discount_redemptions
         (discount_id, order_id, user_email, amount_satang, redeemed_at, status)
       VALUES ('d_live', 'ord_old', 'x@example.com', 1000, '2026-01-03T00:00:00.000Z', 'redeemed')`,
    ).run();

    applyFiles(db, files.slice(idx));

    const rows = db
      .prepare(
        `SELECT id, discount_id, code, max_uses, status, disabled_reason, issued_at
         FROM shop_discount_redeem_codes ORDER BY code`,
      )
      .all();
    expect(rows).toEqual([
      {
        id: "rc_d_live",
        discount_id: "d_live",
        code: "LIVE10",
        max_uses: null,
        status: "active",
        disabled_reason: null,
        issued_at: "2026-01-01T00:00:00.000Z",
      },
      {
        id: "rc_d_off",
        discount_id: "d_off",
        code: "OFF10",
        max_uses: null,
        status: "disabled",
        disabled_reason: "manual",
        issued_at: "2026-01-01T00:00:00.000Z",
      },
    ]);
    // v1 rows keep v1 semantics; old redemptions have no code id.
    expect(
      db
        .prepare(
          `SELECT engine_version, source, redemption_scope, offline_policy, paused_locally, priority
           FROM shop_discount_codes WHERE id = 'd_live'`,
        )
        .get(),
    ).toEqual({
      engine_version: 1,
      source: "local",
      redemption_scope: "local",
      offline_policy: "accept",
      paused_locally: 0,
      priority: 0,
    });
    expect(
      db
        .prepare(
          `SELECT redeem_code_id, customer_phone, central_status FROM shop_discount_redemptions`,
        )
        .get(),
    ).toEqual({
      redeem_code_id: null,
      customer_phone: null,
      central_status: null,
    });

    const bd1 = d1Shim(db);
    const live = await validateDiscount(bd1, { code: " live10 ", ...CTX });
    expect(live).toMatchObject({
      ok: true,
      code: "LIVE10",
      redeemCodeId: "rc_d_live",
    });
    // Same answer as before 0052 for an inactive code.
    expect(
      await validateDiscount(bd1, { code: "OFF10", ...CTX }),
    ).toMatchObject({ ok: false, reason: "INACTIVE" });
    expect(
      await validateDiscount(bd1, { code: "AUTO-ABCDEF1234", ...CTX }),
    ).toMatchObject({ ok: false, reason: "NOT_FOUND" });
  });
});

describe("triggers keep single-code promotions in step", () => {
  it("createDiscount and direct SQL inserts both get a redeem code", async () => {
    const id = await createDiscount(d1, {
      code: "hello10",
      kind: "percent",
      valuePercent: 10,
    });
    expect(rc("HELLO10")).toMatchObject({
      id: `rc_${id}`,
      discount_id: id,
      status: "active",
      max_uses: null,
    });
    sqlite
      .prepare(
        `INSERT INTO shop_discount_codes (id, code, method, kind, value_satang, active, created_at, updated_at)
         VALUES ('d_sql', 'SQL50', 'code', 'fixed_satang', 5000, 1, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`,
      )
      .run();
    expect(rc("SQL50")).toMatchObject({ discount_id: "d_sql" });
    expect(await validateDiscount(d1, { code: "sql50", ...CTX })).toMatchObject(
      { ok: true, amountSatang: 5000 },
    );
  });

  it("switching a promotion off and on switches its code", async () => {
    const id = await createDiscount(d1, {
      code: "TOGGLE",
      kind: "percent",
      valuePercent: 10,
    });
    sqlite
      .prepare(`UPDATE shop_discount_codes SET active = 0 WHERE id = ?`)
      .run(id);
    expect(rc("TOGGLE")).toMatchObject({
      status: "disabled",
      disabled_reason: "manual",
    });
    expect(
      await validateDiscount(d1, { code: "TOGGLE", ...CTX }),
    ).toMatchObject({ ok: false, reason: "INACTIVE" });
    sqlite
      .prepare(`UPDATE shop_discount_codes SET active = 1 WHERE id = ?`)
      .run(id);
    expect(rc("TOGGLE")).toMatchObject({
      status: "active",
      disabled_reason: null,
    });
    expect(
      await validateDiscount(d1, { code: "TOGGLE", ...CTX }),
    ).toMatchObject({ ok: true });
  });

  it("a code already used as a personal code fails the whole create", async () => {
    const set = await personalPromotion();
    await addRedeemCodes(d1, set, [{ code: "TAKEN1" }]);
    await expect(
      createDiscount(d1, { code: "TAKEN1", kind: "percent", valuePercent: 5 }),
    ).rejects.toThrow();
    expect(
      sqlite
        .prepare(
          `SELECT COUNT(*) AS n FROM shop_discount_codes WHERE code = 'TAKEN1'`,
        )
        .get(),
    ).toEqual({ n: 0 });
  });

  it("refuses codes in the sentinel namespace", async () => {
    for (const code of ["AUTO-123", "set-abc"]) {
      await expect(
        createDiscount(d1, { code, kind: "percent", valuePercent: 5 }),
      ).rejects.toThrow(/AUTO- or SET-/);
    }
  });
});

describe("sentinels are never found", () => {
  it("AUTO- and SET- promotion codes can't be typed in", async () => {
    const auto = await createDiscount(d1, {
      method: "automatic",
      kind: "percent",
      valuePercent: 50,
    });
    const set = await personalPromotion();
    const codes = sqlite
      .prepare(`SELECT id, code FROM shop_discount_codes WHERE id IN (?, ?)`)
      .all(auto, set) as Array<{ id: string; code: string }>;
    expect(codes.map((c) => c.code.split("-")[0]).sort()).toEqual([
      "AUTO",
      "SET",
    ]);
    for (const { code } of codes) {
      expect(await validateDiscount(d1, { code, ...CTX })).toMatchObject({
        ok: false,
        reason: "NOT_FOUND",
      });
      expect(rc(code)).toBeUndefined();
    }
  });
});

describe("addRedeemCodes", () => {
  it("reports one result per item, in order", async () => {
    const set = await personalPromotion();
    const other = await createDiscount(d1, {
      code: "OTHER",
      kind: "percent",
      valuePercent: 5,
    });
    expect(other).toBeTruthy();
    const first = await addRedeemCodes(d1, set, [
      { code: "p-0001", maxUses: 1, externalRef: "x1" },
    ]);
    expect(first).toEqual([
      { code: "P-0001", result: "created", id: expect.any(String) },
    ]);

    const results = await addRedeemCodes(d1, set, [
      { code: "P-0001", externalRef: "x1" }, // retry → exists
      { code: "P-0002", customerEmail: " A@Example.COM " },
      { code: "P-0002" }, // duplicate inside the call
      { code: "OTHER" }, // another promotion's code
      { code: "P-0001", externalRef: "x9" }, // same text, other ref
      { code: "bad code!" },
      { code: "SET-XYZ" },
      { code: "P-0003", customerPhone: "not a phone" },
      { code: "P-0004", maxUses: 0 },
      {
        code: "P-0005",
        customerPhone: "081-234-5678",
        expiresAt: "2027-01-01T00:00:00+07:00",
      },
    ]);
    expect(results.map((r) => r.result)).toEqual([
      "exists",
      "created",
      "code_taken",
      "code_taken",
      "code_taken",
      "invalid",
      "invalid",
      "invalid",
      "invalid",
      "created",
    ]);
    expect(results[0].id).toBe(first[0].id);
    expect(rc("P-0002")).toMatchObject({ customer_email: "a@example.com" });
    expect(rc("P-0005")).toMatchObject({
      customer_phone: "+66812345678",
      expires_at: "2026-12-31T17:00:00.000Z",
    });
  });

  it("refuses automatic promotions and oversized calls", async () => {
    const auto = await createDiscount(d1, {
      method: "automatic",
      kind: "percent",
      valuePercent: 5,
    });
    await expect(addRedeemCodes(d1, auto, [{ code: "NOPE" }])).rejects.toThrow(
      /Automatic/,
    );
    const set = await personalPromotion();
    await expect(
      addRedeemCodes(
        d1,
        set,
        Array.from({ length: 501 }, (_, i) => ({ code: `C${i}` })),
      ),
    ).rejects.toThrow(/At most 500/);
  });
});

describe("per-code usage limit", () => {
  it("a single-use code is claimed once; release gives it back", async () => {
    const set = await personalPromotion();
    const [{ id: rcId }] = await addRedeemCodes(d1, set, [
      { code: "ONCE-1", maxUses: 1 },
    ]);
    const v = await validateDiscount(d1, { code: "once-1", ...CTX });
    expect(v).toMatchObject({ ok: true, code: "ONCE-1", redeemCodeId: rcId });
    expect(v.ok && v.discount.id).toBe(set);

    const claim = (orderId: string, email: string) =>
      reserveRedemption(d1, {
        discountId: set,
        orderId,
        userEmail: email,
        redeemCodeId: rcId,
        amountSatang: 10_000,
      });
    expect(await claim("o1", "a@example.com")).toBe(true);
    expect(await claim("o1", "a@example.com")).toBe(true); // replay
    expect(await claim("o2", "b@example.com")).toBe(false);
    expect(
      await validateDiscount(d1, {
        code: "ONCE-1",
        ...CTX,
        userEmail: "b@example.com",
      }),
    ).toMatchObject({ ok: false, reason: "MAX_REDEMPTIONS_HIT" });
    expect(
      sqlite
        .prepare(
          `SELECT redeem_code_id FROM shop_discount_redemptions WHERE order_id = 'o1'`,
        )
        .get(),
    ).toEqual({ redeem_code_id: rcId });

    await releaseRedemption(d1, "o1");
    expect(await claim("o2", "b@example.com")).toBe(true);
  });

  it("two concurrent checkouts on a max_uses=1 code: exactly one wins", async () => {
    const set = await personalPromotion();
    const [{ id: rcId }] = await addRedeemCodes(d1, set, [
      { code: "RACE-1", maxUses: 1 },
    ]);
    const results = await Promise.all(
      ["r1", "r2"].map((orderId, i) =>
        reserveRedemption(d1, {
          discountId: set,
          orderId,
          userEmail: `buyer${i}@example.com`,
          redeemCodeId: rcId,
          amountSatang: 10_000,
        }),
      ),
    );
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(
      sqlite
        .prepare(
          `SELECT COUNT(*) AS n FROM shop_discount_redemptions WHERE redeem_code_id = ?`,
        )
        .get(rcId),
    ).toEqual({ n: 1 });
  });

  it("a disabled personal code answers NOT_FOUND and can't be reserved", async () => {
    const set = await personalPromotion();
    const [{ id: rcId }] = await addRedeemCodes(d1, set, [{ code: "GONE-1" }]);
    sqlite
      .prepare(
        `UPDATE shop_discount_redeem_codes SET status = 'disabled', disabled_reason = 'used_elsewhere' WHERE id = ?`,
      )
      .run(rcId);
    expect(
      await validateDiscount(d1, { code: "GONE-1", ...CTX }),
    ).toMatchObject({ ok: false, reason: "NOT_FOUND" });
    expect(
      await reserveRedemption(d1, {
        discountId: set,
        orderId: "o1",
        userEmail: "a@example.com",
        redeemCodeId: rcId,
        amountSatang: 1,
      }),
    ).toBe(false);
  });

  it("finalize after a released reservation still records the code", async () => {
    const set = await personalPromotion();
    const [{ id: rcId }] = await addRedeemCodes(d1, set, [
      { code: "LATE-1", maxUses: 1 },
    ]);
    await finalizeRedemption(d1, {
      discountId: set,
      orderId: "o_late",
      userEmail: "a@example.com",
      code: "late-1",
      amountSatang: 10_000,
    });
    expect(
      sqlite
        .prepare(
          `SELECT status, redeem_code_id FROM shop_discount_redemptions WHERE order_id = 'o_late'`,
        )
        .get(),
    ).toEqual({ status: "redeemed", redeem_code_id: rcId });
  });
});

describe("per-code expiry", () => {
  const T = "2027-01-10T10:00:00.000Z";
  const at = (iso: string, deltaMs = 0) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(Date.parse(iso) + deltaMs));
  };

  it("valid until the instant before expires_at, refused from expires_at on", async () => {
    const set = await personalPromotion({ endsAt: "2027-12-31T00:00:00.000Z" });
    const [{ id: rcId }] = await addRedeemCodes(d1, set, [
      { code: "EXP-1", expiresAt: T },
    ]);
    const claim = (orderId: string) =>
      reserveRedemption(d1, {
        discountId: set,
        orderId,
        userEmail: "a@example.com",
        redeemCodeId: rcId,
        amountSatang: 1,
      });

    at(T, -1);
    expect(await validateDiscount(d1, { code: "EXP-1", ...CTX })).toMatchObject(
      { ok: true },
    );
    expect(await claim("before")).toBe(true);

    at(T);
    expect(await validateDiscount(d1, { code: "EXP-1", ...CTX })).toMatchObject(
      { ok: false, reason: "CODE_EXPIRED" },
    );
    expect(await claim("at")).toBe(false);
  });

  it("the promotion's own end still wins when it comes first", async () => {
    const set = await personalPromotion({ endsAt: "2027-01-05T00:00:00.000Z" });
    await addRedeemCodes(d1, set, [{ code: "EXP-2", expiresAt: T }]);
    at("2027-01-06T00:00:00.000Z");
    expect(await validateDiscount(d1, { code: "EXP-2", ...CTX })).toMatchObject(
      { ok: false, reason: "EXPIRED" },
    );
  });
});

describe("customer binding", () => {
  it("email binding ignores case; someone else gets NOT_YOUR_CODE", async () => {
    const set = await personalPromotion();
    const [{ id: rcId }] = await addRedeemCodes(d1, set, [
      { code: "MAIL-1", customerEmail: "a@example.com", maxUses: 1 },
    ]);
    expect(
      await validateDiscount(d1, {
        code: "MAIL-1",
        ...CTX,
        userEmail: "A@Example.com",
      }),
    ).toMatchObject({ ok: true });
    expect(
      await validateDiscount(d1, {
        code: "MAIL-1",
        ...CTX,
        userEmail: "b@example.com",
      }),
    ).toMatchObject({ ok: false, reason: "NOT_YOUR_CODE" });
    // No identity yet (a guest on the cart page): accepted for now,
    // enforced at checkout start and in the reservation.
    expect(
      await validateDiscount(d1, { code: "MAIL-1", ...CTX }),
    ).toMatchObject({ ok: true });

    const claim = (orderId: string, userEmail: string) =>
      reserveRedemption(d1, {
        discountId: set,
        orderId,
        userEmail,
        redeemCodeId: rcId,
        amountSatang: 1,
      });
    expect(await claim("o_b", "b@example.com")).toBe(false);
    expect(await claim("o_a", "A@EXAMPLE.COM")).toBe(true);
  });

  it("phone binding matches 0812… and +66812… alike", async () => {
    const set = await personalPromotion();
    const [{ id: rcId }] = await addRedeemCodes(d1, set, [
      { code: "TEL-1", customerPhone: "0812345678" },
    ]);
    expect(rc("TEL-1")).toMatchObject({ customer_phone: "+66812345678" });
    expect(
      await validateDiscount(d1, {
        code: "TEL-1",
        ...CTX,
        userEmail: "someone@example.com",
        userPhone: "+66 81 234 5678",
      }),
    ).toMatchObject({ ok: true });
    expect(
      await validateDiscount(d1, {
        code: "TEL-1",
        ...CTX,
        userEmail: "someone@example.com",
        userPhone: "0899999999",
      }),
    ).toMatchObject({ ok: false, reason: "NOT_YOUR_CODE" });
    const claim = (orderId: string, userPhone: string) =>
      reserveRedemption(d1, {
        discountId: set,
        orderId,
        userEmail: "someone@example.com",
        userPhone,
        redeemCodeId: rcId,
        amountSatang: 1,
      });
    expect(await claim("o_x", "0899999999")).toBe(false);
    expect(await claim("o_y", "081-234-5678")).toBe(true);
    expect(
      sqlite
        .prepare(
          `SELECT customer_phone FROM shop_discount_redemptions WHERE order_id = 'o_y'`,
        )
        .get(),
    ).toEqual({ customer_phone: "+66812345678" });
  });

  it("customer id binding matches the signed-in user", async () => {
    const set = await personalPromotion();
    await addRedeemCodes(d1, set, [{ code: "USER-1", customerId: "usr_1" }]);
    expect(
      await validateDiscount(d1, { code: "USER-1", ...CTX, userId: "usr_1" }),
    ).toMatchObject({ ok: true });
    expect(
      await validateDiscount(d1, { code: "USER-1", ...CTX, userId: "usr_2" }),
    ).toMatchObject({ ok: false, reason: "NOT_YOUR_CODE" });
  });
});

describe("phone as the third per-customer identity", () => {
  it("max_per_customer counts a phone-only buyer across formats", async () => {
    const id = await createDiscount(d1, {
      code: "PERPHONE",
      kind: "percent",
      valuePercent: 10,
      maxPerCustomer: 1,
    });
    const v = await validateDiscount(d1, { code: "PERPHONE", ...CTX });
    const rcId = v.ok ? v.redeemCodeId : null;
    const claim = (orderId: string, userPhone: string) =>
      reserveRedemption(d1, {
        discountId: id,
        orderId,
        userPhone,
        redeemCodeId: rcId,
        amountSatang: 1,
      });
    expect(await claim("o1", "0812345678")).toBe(true);
    expect(await claim("o2", "+66812345678")).toBe(false);
    expect(
      await validateDiscount(d1, {
        code: "PERPHONE",
        ...CTX,
        userPhone: "081 234 5678",
      }),
    ).toMatchObject({ ok: false, reason: "MAX_PER_CUSTOMER_HIT" });
    expect(await claim("o3", "0899999999")).toBe(true);
  });
});
