/**
 * "Copy pay link" (PR 8): staff send the customer their order page
 * carrying a signed pay-link token. It is a different HMAC from the
 * "placed in this browser" cookie's proof, so a leaked link cannot be
 * pasted in as the cookie once the order is paid.
 *
 *  - only admins make one, only while the order awaits payment, and
 *    each one is audit-logged;
 *  - opening it while pending remembers the browser (the cookie) and
 *    drops the token from the URL; the page then opens without an email;
 *  - a tampered token, another order's token, or a paid order's link
 *    proves nothing (the usual 404 for a stranger);
 *  - MCP get_order returns the same link, only to admins with customer
 *    access, only while pending.
 */
import type Database from "better-sqlite3";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { d1Shim, migratedDatabase } from "$lib/server/testing/sqlite-d1";
import { D1ContentProvider } from "$lib/server/content/providers/d1";
import {
  ORDER_ACCESS_COOKIE,
  canViewOrder,
  payLinkToken,
  payLinkAccess,
  verifyPayLinkToken,
} from "$lib/server/shop/order-access";
import { handleMessage } from "$lib/server/mcp/protocol";
import type { ToolContext } from "$lib/server/mcp/tools";
import { actions as adminActions } from "../../routes/(admin)/admin/shop/orders/[id]/+page.server";
import { load as orderPageLoad } from "../../routes/(www)/[locale]/order/[orderNumber]/+page.server";

vi.mock("$app/environment", () => ({ dev: false }));

const SECRET = "test-secret-0123456789abcdef0123456789";
const ORIGIN = "https://shop.example";
let sqlite: Database.Database;
let d1: D1Database;

const contentStub = {
  listWebhooksByEvent: async () => [],
  getSettings: async () => ({
    enabledPlugins: ["shop"],
    supportedLocales: ["en", "th"],
  }),
} as unknown as import("$lib/server/content/types").ContentProvider;

const env = (secret: string | undefined = SECRET) =>
  ({ DB: d1, BETTER_AUTH_SECRET: secret }) as unknown as App.Platform["env"];

beforeEach(() => {
  sqlite = migratedDatabase();
  d1 = d1Shim(sqlite);
  seedOrder("P1", "pending");
  seedOrder("P2", "pending");
  seedOrder("PD", "paid");
  seedOrder("PC", "pending", "cod");
  for (const role of ["admin", "editor"]) {
    sqlite
      .prepare(
        `INSERT INTO users (id, name, email, email_verified, role, created_at, updated_at)
         VALUES (?, ?, ?, 1, ?, '', '')`,
      )
      .run(`${role}-1`, role, `${role}@example.com`, role);
  }
});

function seedOrder(
  id: string,
  status: "pending" | "paid",
  provider = "promptpay_direct",
) {
  sqlite
    .prepare(
      `INSERT INTO shop_orders (id, order_number, email, status, financial_status,
         provider_name, subtotal_satang, total_satang, paid_at, created_at, updated_at)
       VALUES (?, ?, 'buyer@example.com', ?, ?, ?, 25000, 25000, ?,
         '2026-12-25T00:00:00Z', '2026-12-25T00:00:00Z')`,
    )
    .run(
      id,
      `KP-2026-${id}`,
      status,
      status,
      provider,
      status === "paid" ? "2026-12-25T01:00:00Z" : null,
    );
}

/** A cookie jar that keeps what is set, like a browser. */
function jar() {
  const store = new Map<string, string>();
  return {
    store,
    get: (k: string) => store.get(k),
    getAll: () => [...store].map(([name, value]) => ({ name, value })),
    set: (k: string, v: string) => void store.set(k, v),
    delete: (k: string) => void store.delete(k),
    serialize: () => "",
  };
}

function adminEvent(
  id: string,
  fields: Record<string, string>,
  role = "admin",
) {
  const url = new URL(`${ORIGIN}/admin/shop/orders/${id}`);
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return {
    request: new Request(url, { method: "POST", body: fd }),
    url,
    params: { id },
    platform: { env: env() },
    locals: {
      user: { id: `${role}-1`, role, email: `${role}@example.com` },
      content: contentStub,
    },
  } as never;
}

async function makeLink(
  id: string,
  fields: Record<string, string> = {},
  role = "admin",
) {
  const res = (await adminActions.payLink(adminEvent(id, fields, role))) as {
    status?: number;
    data?: Record<string, unknown>;
    payLink?: string;
  };
  return res;
}

/** Open a URL on the customer order page as an anonymous visitor. */
async function open(href: string, cookies = jar()) {
  const url = new URL(href);
  const orderNumber = decodeURIComponent(url.pathname.split("/")[3]);
  try {
    const data = await orderPageLoad({
      params: { locale: url.pathname.split("/")[1], orderNumber },
      platform: { env: env() },
      url,
      cookies,
      locals: { user: null, content: contentStub },
      request: new Request(url),
    } as never);
    return { kind: "page" as const, data, cookies };
  } catch (e) {
    const err = e as { status?: number; location?: string };
    if (err.location)
      return {
        kind: "redirect" as const,
        status: err.status,
        location: err.location,
        cookies,
      };
    return { kind: "error" as const, status: err.status, cookies };
  }
}

describe("tokens", () => {
  it("verifies only this order's proof, in constant time, never throwing", async () => {
    const t = await payLinkToken(SECRET, "KP-2026-P1");
    expect(t).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(await verifyPayLinkToken(SECRET, "KP-2026-P1", t)).toBe(true);
    expect(await verifyPayLinkToken(SECRET, "KP-2026-P2", t)).toBe(false);
    const flipped = (t[0] === "A" ? "B" : "A") + t.slice(1);
    expect(await verifyPayLinkToken(SECRET, "KP-2026-P1", flipped)).toBe(false);
    expect(await verifyPayLinkToken(SECRET, "KP-2026-P1", t + "x")).toBe(false);
    expect(await verifyPayLinkToken(SECRET, "KP-2026-P1", "x".repeat(65))).toBe(
      false,
    );
    expect(await verifyPayLinkToken(SECRET, "KP-2026-P1", "")).toBe(false);
    expect(await verifyPayLinkToken(undefined, "KP-2026-P1", t)).toBe(false);
    expect(await verifyPayLinkToken("another-secret", "KP-2026-P1", t)).toBe(
      false,
    );
  });

  it("the link's token is not the cookie's proof", async () => {
    const res = await makeLink("P1");
    const token = new URL(res.payLink!).searchParams.get("access")!;
    const cookies = jar();
    await payLinkAccess({
      order: { orderNumber: "KP-2026-P1", financialStatus: "pending" },
      url: new URL(res.payLink!),
      cookies: cookies as never,
      secret: SECRET,
    });
    const granted = cookies.store.get(ORDER_ACCESS_COOKIE)!;
    expect(granted).toMatch(/^KP-2026-P1\.[A-Za-z0-9_-]{22}$/);
    expect(granted).not.toBe(`KP-2026-P1.${token}`);
  });

  it("a paid order's old link cannot be pasted in as the cookie", async () => {
    // Regression: the pay-link token used to be the cookie's HMAC, so
    // `khaopad_order_access=<number>.<token>` opened a paid order (PII).
    const token = await payLinkToken(SECRET, "KP-2026-PD");
    const forged = jar();
    forged.store.set(ORDER_ACCESS_COOKIE, `KP-2026-PD.${token}`);
    expect(
      await canViewOrder({
        order: { orderNumber: "KP-2026-PD", email: "b@x.com", userId: null },
        user: null,
        email: null,
        cookies: forged as never,
        secret: SECRET,
      }),
    ).toBe(false);
  });
});

describe("admin: Copy pay link", () => {
  it("makes the link for a pending order, in the chosen language, audit-logged", async () => {
    const res = await makeLink("P1", { locale: "th" });
    expect(res.payLink).toMatch(
      new RegExp(`^${ORIGIN}/th/order/KP-2026-P1\\?access=[A-Za-z0-9_-]{22}$`),
    );
    const audit = sqlite
      .prepare(
        `SELECT action, entity_id, user_id FROM audit_log WHERE action = 'order.pay_link_created'`,
      )
      .all();
    expect(audit).toEqual([
      { action: "order.pay_link_created", entity_id: "P1", user_id: "admin-1" },
    ]);
  });

  it("an unknown language falls back to the default", async () => {
    const res = await makeLink("P1", { locale: "../evil" });
    expect(res.payLink).toContain(`${ORIGIN}/en/order/KP-2026-P1?access=`);
  });

  it("refuses editors, paid orders and a missing secret", async () => {
    expect((await makeLink("P1", {}, "editor")).status).toBe(403);
    expect((await makeLink("PD")).status).toBe(409);
    const noSecret = adminEvent("P1", {}) as unknown as {
      platform: { env: unknown };
    };
    noSecret.platform.env = env("");
    const r = (await adminActions.payLink(noSecret as never)) as {
      status?: number;
    };
    expect(r.status).toBe(503);
    expect(
      sqlite
        .prepare(
          `SELECT COUNT(*) AS n FROM audit_log WHERE action = 'order.pay_link_created'`,
        )
        .get(),
    ).toEqual({ n: 0 });
  });

  it("refuses a cash-on-delivery order: the courier collects, nothing to pay online", async () => {
    expect((await makeLink("PC")).status).toBe(409);
    expect(
      sqlite
        .prepare(
          `SELECT COUNT(*) AS n FROM audit_log WHERE action = 'order.pay_link_created'`,
        )
        .get(),
    ).toEqual({ n: 0 });
  });

  it("404 for an order that does not exist", async () => {
    await expect(makeLink("nope")).rejects.toMatchObject({ status: 404 });
  });
});

describe("customer opens the link", () => {
  it("pending: remembered, token dropped from the URL, page opens without an email", async () => {
    const link = (await makeLink("P1", { locale: "th" })).payLink!;
    const first = await open(link);
    expect(first).toMatchObject({
      kind: "redirect",
      status: 303,
      location: "/th/order/KP-2026-P1",
    });
    const second = await open(ORIGIN + first.location, first.cookies);
    expect(second.kind).toBe("page");
    const data = second.data as { order: { orderNumber: string } };
    expect(data.order.orderNumber).toBe("KP-2026-P1");
  });

  it("other query parameters survive the clean-up", async () => {
    const link = (await makeLink("P1")).payLink! + "&utm_source=line";
    const r = await open(link);
    expect(r).toMatchObject({
      location: "/en/order/KP-2026-P1?utm_source=line",
    });
  });

  it("a tampered token, or another order's token, is the usual 404", async () => {
    const link = new URL((await makeLink("P1")).payLink!);
    const t = link.searchParams.get("access")!;
    link.searchParams.set("access", (t[0] === "A" ? "B" : "A") + t.slice(1));
    const tampered = await open(link.href);
    expect(tampered).toMatchObject({ kind: "error", status: 404 });
    expect(tampered.cookies.store.size).toBe(0);

    const p2 = new URL((await makeLink("P2")).payLink!);
    const swapped = `${ORIGIN}/en/order/KP-2026-P1?access=${p2.searchParams.get("access")}`;
    expect(await open(swapped)).toMatchObject({ kind: "error", status: 404 });
  });

  it("once paid, an old link proves nothing (no cookie, 404 for a stranger)", async () => {
    const link = (await makeLink("P1")).payLink!;
    sqlite
      .prepare(
        `UPDATE shop_orders SET status = 'paid', financial_status = 'paid' WHERE id = 'P1'`,
      )
      .run();
    const r = await open(link);
    expect(r).toMatchObject({ kind: "error", status: 404 });
    expect(r.cookies.store.size).toBe(0);
    // The buyer still gets in the usual ways (email from the receipt).
    expect(
      await canViewOrder({
        order: {
          orderNumber: "KP-2026-P1",
          email: "buyer@example.com",
          userId: null,
        },
        user: null,
        email: "buyer@example.com",
        cookies: jar() as never,
        secret: SECRET,
      }),
    ).toBe(true);
  });
});

describe("MCP get_order", () => {
  function ctx(
    opts: { keyScopes?: string[]; platform?: boolean } = {},
  ): ToolContext {
    sqlite
      .prepare(
        `INSERT OR IGNORE INTO users (id, name, email, email_verified, role, created_at, updated_at)
         VALUES ('u-admin', 'Admin', 'admin@example.com', 1, 'admin', '', '')`,
      )
      .run();
    sqlite
      .prepare(
        `INSERT OR REPLACE INTO site_settings (key, value) VALUES ('enabledPlugins', ?)`,
      )
      .run(JSON.stringify(["shop"]));
    const content = new D1ContentProvider(d1);
    return {
      principal: {
        via: opts.keyScopes ? "api_key" : "oauth",
        user: {
          id: "u-admin",
          name: "Admin",
          email: "admin@example.com",
          emailVerified: true,
          image: null,
          role: "admin",
          createdAt: "",
          updatedAt: "",
        },
        oauthScopes: opts.keyScopes ? null : (["mcp:read"] as never),
        keyScopes: (opts.keyScopes ?? null) as never,
        clientName: "Test",
        credentialId: "g1",
      },
      content,
      d1,
      origin: ORIGIN,
      shopEnabled: async () => true,
      platform:
        opts.platform === false ? undefined : ({ env: env() } as App.Platform),
    } as ToolContext;
  }

  async function getOrder(c: ToolContext, number: string) {
    const res = (await handleMessage(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "get_order", arguments: { order_number: number } },
      },
      c,
    )) as { result: { structuredContent: Record<string, unknown> } };
    return res.result.structuredContent;
  }

  it("returns the pay link for a pending order to an admin with customer access", async () => {
    const o = await getOrder(ctx(), "KP-2026-P1");
    const expected = `${ORIGIN}/en/order/KP-2026-P1?access=${await payLinkToken(SECRET, "KP-2026-P1")}`;
    expect(o.pay_link).toBe(expected);
  });

  it("not for a paid order, not without customer access, not without the secret", async () => {
    expect(await getOrder(ctx(), "KP-2026-PD")).not.toHaveProperty("pay_link");
    expect(await getOrder(ctx(), "KP-2026-PC")).not.toHaveProperty("pay_link");
    expect(
      await getOrder(
        ctx({ keyScopes: ["mcp:read", "orders:read"] }),
        "KP-2026-P1",
      ),
    ).not.toHaveProperty("pay_link");
    expect(
      await getOrder(ctx({ platform: false }), "KP-2026-P1"),
    ).not.toHaveProperty("pay_link");
  });
});
