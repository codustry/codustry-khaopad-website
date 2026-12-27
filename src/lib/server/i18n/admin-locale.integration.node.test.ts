import { isRedirect } from "@sveltejs/kit";
import { beforeEach, describe, expect, it } from "vitest";
import type Database from "better-sqlite3";
import { d1Shim, migratedDatabase } from "$lib/server/testing/sqlite-d1";

/**
 * Migration 0074 (users.admin_locale) and the two writers of it: the
 * Admin → Profile language setting and POST /admin/locale (the header
 * menu). Real SQLite with every migration replayed.
 */
const { actions } =
  await import("../../../routes/(admin)/admin/profile/+page.server");
const { POST } = await import("../../../routes/(admin)/admin/locale/+server");

type CookieCall = {
  op: "set" | "delete";
  name: string;
  value?: string;
  opts: Record<string, unknown>;
};

function fakeCookies(calls: CookieCall[]) {
  return {
    get: () => undefined,
    getAll: () => [],
    set: (name: string, value: string, opts: Record<string, unknown>) =>
      calls.push({ op: "set", name, value, opts }),
    delete: (name: string, opts: Record<string, unknown>) =>
      calls.push({ op: "delete", name, opts }),
    serialize: () => "",
  };
}

/** Runs the action; resolves with its result or the thrown redirect/error. */
const updateLanguage = (event: never) =>
  Promise.resolve(actions.updateLanguage(event));

let db: Database.Database;
let d1: D1Database;
const USER = {
  id: "u1",
  name: "สมศรี",
  email: "owner@example.com",
  emailVerified: true,
  image: null,
  role: "admin" as const,
  adminLocale: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

const storedLocale = () =>
  (
    db.prepare("SELECT admin_locale FROM users WHERE id = ?").get("u1") as {
      admin_locale: string | null;
    }
  ).admin_locale;

beforeEach(() => {
  db = migratedDatabase();
  d1 = d1Shim(db);
  db.prepare(
    "INSERT INTO users (id, name, email, email_verified, role, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?, ?)",
  ).run("u1", USER.name, USER.email, "admin", USER.createdAt, USER.updatedAt);
});

describe("migration 0074_admin_locale", () => {
  it("adds a nullable users.admin_locale column", () => {
    const cols = db.prepare("PRAGMA table_info(users)").all() as {
      name: string;
      notnull: number;
      dflt_value: unknown;
    }[];
    const col = cols.find((c) => c.name === "admin_locale");
    expect(col).toBeDefined();
    expect(col!.notnull).toBe(0);
    expect(col!.dflt_value).toBeNull();
    // Existing rows (inserted without it) read NULL = "automatic".
    expect(storedLocale()).toBeNull();
  });
});

function profileEvent(form: Record<string, string>, calls: CookieCall[]) {
  const body = new FormData();
  for (const [k, v] of Object.entries(form)) body.set(k, v);
  return {
    request: new Request("http://localhost/admin/profile?/updateLanguage", {
      method: "POST",
      body,
    }),
    locals: { user: USER },
    platform: { env: { DB: d1 } },
    cookies: fakeCookies(calls),
  } as never;
}

describe("Admin → Profile: admin language", () => {
  it("saves the preference, sets the admin cookie and redirects", async () => {
    const calls: CookieCall[] = [];
    const err = await updateLanguage(
      profileEvent({ adminLocale: "th" }, calls),
    ).then(
      () => null,
      (e: unknown) => e,
    );
    expect(isRedirect(err)).toBe(true);
    expect((err as { status: number; location: string }).status).toBe(303);
    expect((err as { location: string }).location).toBe(
      "/admin/profile?saved=language",
    );
    expect(storedLocale()).toBe("th");
    expect(calls).toEqual([
      expect.objectContaining({
        op: "set",
        name: "KP_ADMIN_LOCALE",
        value: "th",
        opts: expect.objectContaining({ path: "/admin", httpOnly: false }),
      }),
    ]);
  });

  it("'Automatic' clears the preference and the cookie", async () => {
    db.prepare("UPDATE users SET admin_locale = 'en' WHERE id = 'u1'").run();
    const calls: CookieCall[] = [];
    await updateLanguage(profileEvent({ adminLocale: "" }, calls)).catch(
      () => null,
    );
    expect(storedLocale()).toBeNull();
    expect(calls).toEqual([
      expect.objectContaining({
        op: "delete",
        name: "KP_ADMIN_LOCALE",
        opts: expect.objectContaining({ path: "/admin" }),
      }),
    ]);
  });

  it("rejects a locale that is not offered", async () => {
    const calls: CookieCall[] = [];
    const result = await updateLanguage(
      profileEvent({ adminLocale: "zh" }, calls),
    );
    expect(result).toMatchObject({ ok: false });
    expect(storedLocale()).toBeNull();
    expect(calls).toEqual([]);
  });

  it("requires a staff session", async () => {
    const event = profileEvent({ adminLocale: "th" }, []) as unknown as {
      locals: { user: unknown };
    };
    event.locals.user = { ...USER, role: "customer" };
    const err = await updateLanguage(event as never).then(
      () => null,
      (e: unknown) => e,
    );
    expect((err as { status: number }).status).toBe(403);
    expect(storedLocale()).toBeNull();
  });
});

describe("POST /admin/locale (header menu)", () => {
  const call = (body: unknown, calls: CookieCall[], user: unknown = USER) =>
    POST({
      request: new Request("http://localhost/admin/locale", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
      locals: { user },
      platform: { env: { DB: d1 } },
      cookies: fakeCookies(calls),
    } as never);

  it("saves the signed-in user's preference and sets the cookie", async () => {
    const calls: CookieCall[] = [];
    const res = await call({ locale: "en" }, calls);
    expect(res.status).toBe(204);
    expect(storedLocale()).toBe("en");
    expect(calls[0]).toMatchObject({
      op: "set",
      name: "KP_ADMIN_LOCALE",
      value: "en",
    });
  });

  it("rejects unsupported locales and anonymous callers", async () => {
    const calls: CookieCall[] = [];
    await expect(call({ locale: "zz" }, calls)).rejects.toMatchObject({
      status: 400,
    });
    await expect(call({ locale: "th" }, calls, null)).rejects.toMatchObject({
      status: 401,
    });
    expect(storedLocale()).toBeNull();
    expect(calls).toEqual([]);
  });
});
