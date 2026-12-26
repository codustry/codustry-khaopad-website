/**
 * Auth hardening, exercised through the REAL createAuth config against
 * the real migrations in better-sqlite3 (same harness as the other
 * integration tests):
 *
 *   - public HTTP sign-up is refused; server-side sign-up still works and
 *     creates least-privilege `customer` accounts
 *   - first-admin promotion is conditional (one winner)
 *   - email OTP stays open to customers and closed to staff
 *   - Better Auth's own user writes enforce the avatar rule
 *   - the client IP comes from cf-connecting-ip, not x-forwarded-for
 *   - one pending invitation per email
 */
import Database from "better-sqlite3";
import { readFileSync, readdirSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const sent: Array<{ email: string; otp: string }> = [];
vi.mock("./otp-email", () => ({
  sendSignInOtpEmail: async (
    _env: unknown,
    msg: { email: string; otp: string },
  ) => {
    sent.push(msg);
  },
}));

const { createAuth } = await import("./index");
const { guardedAuthHandler } = await import("./rate-limit-guard");
const { claimFirstSuperAdmin, discardBootstrapUser, hasAnySuperAdmin } =
  await import("./bootstrap");
const { createInvitation, listPendingInvitationsForEmail } =
  await import("../invitations");

const MIGRATIONS_DIR = new URL("../../../../drizzle", import.meta.url).pathname;
const BASE = "http://localhost:5173";

function applyMigrations(db: Database.Database) {
  for (const file of readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith(".sql"))
    .sort()) {
    const sql = readFileSync(`${MIGRATIONS_DIR}/${file}`, "utf8");
    for (const stmt of sql.split("--> statement-breakpoint")) {
      if (stmt.trim()) db.exec(stmt);
    }
  }
}

/** Minimal D1Database shim over better-sqlite3. */
function d1Shim(db: Database.Database): D1Database {
  const run = (sql: string, params: unknown[]) => {
    const numbered = [...sql.matchAll(/\?(\d+)/g)].map((m) => Number(m[1]));
    const bound =
      numbered.length > 0 ? numbered.map((n) => params[n - 1]) : params;
    const stmt = db.prepare(sql.replace(/\?\d+/g, "?"));
    if (stmt.reader) {
      return { results: stmt.all(...bound), success: true, meta: {} };
    }
    const info = stmt.run(...bound);
    return { results: [], success: true, meta: { changes: info.changes } };
  };
  const makeStmt = (sql: string, params: unknown[] = []): D1PreparedStatement =>
    ({
      bind: (...p: unknown[]) => makeStmt(sql, p),
      all: async () => run(sql, params),
      run: async () => run(sql, params),
      first: async (col?: string) => {
        const r = run(sql, params).results as Record<string, unknown>[];
        const row = r[0] ?? null;
        return col && row ? row[col] : row;
      },
      raw: async () =>
        (run(sql, params).results as Record<string, unknown>[]).map((r) =>
          Object.values(r),
        ),
    }) as unknown as D1PreparedStatement;
  return {
    prepare: (sql: string) => makeStmt(sql),
    batch: async (stmts: D1PreparedStatement[]) => {
      const out = [];
      for (const s of stmts) out.push(await s.run());
      return out;
    },
  } as unknown as D1Database;
}

let sqlite: Database.Database;
let d1: D1Database;
let auth: ReturnType<typeof createAuth>;

function insertUser(id: string, email: string, role: string) {
  const now = new Date().toISOString();
  sqlite
    .prepare(
      "INSERT INTO users (id, name, email, email_verified, role, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?, ?)",
    )
    .run(id, id, email, role, now, now);
}

const roleOf = (email: string) =>
  (
    sqlite.prepare("SELECT role FROM users WHERE email = ?").get(email) as
      { role: string } | undefined
  )?.role ?? null;

const count = (sql: string, ...args: unknown[]) =>
  (sqlite.prepare(sql).get(...args) as { n: number }).n;

let ipCounter = 0;
const headers = () =>
  new Headers({
    origin: BASE,
    "cf-connecting-ip": `198.51.100.${(ipCounter++ % 250) + 1}`,
  });

beforeEach(() => {
  sent.length = 0;
  sqlite = new Database(":memory:");
  applyMigrations(sqlite);
  d1 = d1Shim(sqlite);
  auth = createAuth(d1, {
    BETTER_AUTH_SECRET: "test-secret-test-secret-test-secret-0123",
    BETTER_AUTH_URL: BASE,
  });
});

describe("public sign-up", () => {
  it("POST /api/auth/sign-up/email returns 4xx and creates no user", async () => {
    const res = await guardedAuthHandler(
      auth,
      new Request(`${BASE}/api/auth/sign-up/email`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: BASE },
        body: JSON.stringify({
          email: "stranger@example.com",
          password: "stranger-pass-123",
          name: "Stranger",
        }),
      }),
      undefined,
    );
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBeLessThan(500);
    expect(count("SELECT count(*) AS n FROM users")).toBe(0);
  });

  it("server-side signUpEmail still works and starts as customer", async () => {
    await auth.api.signUpEmail({
      body: {
        name: "First",
        email: "first@example.com",
        password: "first-pass-1234",
      },
      headers: headers(),
    });
    expect(roleOf("first@example.com")).toBe("customer");
  });

  it("fails closed even if the HTTP block were bypassed", async () => {
    // Straight to auth.handler, skipping guardedAuthHandler.
    const res = await auth.handler(
      new Request(`${BASE}/api/auth/sign-up/email`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: BASE,
          "cf-connecting-ip": "203.0.113.50",
        },
        body: JSON.stringify({
          email: "bypass@example.com",
          password: "bypass-pass-123",
          name: "Bypass",
          role: "super_admin",
        }),
      }),
    );
    // Either refused (role is not client-settable) or created as customer.
    if (res.ok) expect(roleOf("bypass@example.com")).toBe("customer");
    expect(["author", "editor", "admin", "super_admin"]).not.toContain(
      roleOf("bypass@example.com"),
    );
  });
});

describe("first-admin bootstrap", () => {
  it("promotes exactly one of several concurrent sign-ups", async () => {
    for (const i of [1, 2, 3])
      insertUser(`u${i}`, `u${i}@example.com`, "customer");
    const results = await Promise.all(
      ["u1", "u2", "u3"].map((id) => claimFirstSuperAdmin(d1, id)),
    );
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(
      count("SELECT count(*) AS n FROM users WHERE role = 'super_admin'"),
    ).toBe(1);
    expect(await hasAnySuperAdmin(d1)).toBe(true);
  });

  it("refuses once a super_admin exists, and the loser can be discarded", async () => {
    insertUser("owner", "owner@example.com", "super_admin");
    insertUser("late", "late@example.com", "customer");
    expect(await claimFirstSuperAdmin(d1, "late")).toBe(false);
    await discardBootstrapUser(d1, "late");
    expect(roleOf("late@example.com")).toBe(null);
    expect(roleOf("owner@example.com")).toBe("super_admin");
  });
});

describe("email OTP: customers yes, staff no", () => {
  const sendOtp = (email: string) =>
    auth.api.sendVerificationOTP({
      body: { email, type: "sign-in" },
      headers: headers(),
    });
  const signIn = (email: string, otp: string) =>
    auth.api.signInEmailOTP({ body: { email, otp }, headers: headers() });

  it("lets a new shopper sign up by OTP, as a customer", async () => {
    await sendOtp("shopper@example.com");
    expect(sent).toHaveLength(1);
    await signIn("shopper@example.com", sent[0].otp);
    expect(roleOf("shopper@example.com")).toBe("customer");
  });

  it("lets an existing customer sign in", async () => {
    insertUser("c1", "c1@example.com", "customer");
    await sendOtp("c1@example.com");
    const res = await signIn("c1@example.com", sent[0].otp);
    expect(res.user.email).toBe("c1@example.com");
  });

  it("never mails a code to staff, and answers the same as a send", async () => {
    for (const [i, role] of [
      "author",
      "editor",
      "admin",
      "super_admin",
    ].entries()) {
      insertUser(`s${i}`, `${role}@example.com`, role);
      expect(await sendOtp(`${role}@example.com`)).toEqual({ success: true });
    }
    expect(sent).toHaveLength(0);
  });

  it("refuses a staff OTP sign-in even with a valid code", async () => {
    insertUser("p1", "promoted@example.com", "customer");
    await sendOtp("promoted@example.com");
    sqlite.prepare("UPDATE users SET role = 'editor' WHERE id = 'p1'").run();
    await expect(signIn("promoted@example.com", sent[0].otp)).rejects.toThrow();
    expect(
      count("SELECT count(*) AS n FROM sessions WHERE user_id = 'p1'"),
    ).toBe(0);
  });

  it("refuses an OTP password reset for staff", async () => {
    insertUser("s9", "staff@example.com", "admin");
    await expect(
      auth.api.resetPasswordEmailOTP({
        body: {
          email: "staff@example.com",
          otp: "000000",
          password: "new-pass-12345",
        },
        headers: headers(),
      }),
    ).rejects.toThrow(/Invalid OTP/i);
  });

  it("rejects a non-https image on OTP sign-up", async () => {
    await sendOtp("pic@example.com");
    await expect(
      auth.api.signInEmailOTP({
        body: {
          email: "pic@example.com",
          otp: sent[0].otp,
          image: "javascript:alert(1)",
        } as never,
        headers: headers(),
      }),
    ).rejects.toThrow(/https/);
    expect(roleOf("pic@example.com")).toBe(null);
  });
});

describe("Better Auth user writes and client IP", () => {
  async function signInCustomer(extra: Record<string, string> = {}) {
    insertUser("c2", "c2@example.com", "customer");
    await auth.api.sendVerificationOTP({
      body: { email: "c2@example.com", type: "sign-in" },
      headers: headers(),
    });
    const res = await auth.api.signInEmailOTP({
      body: { email: "c2@example.com", otp: sent[0].otp },
      headers: new Headers({ origin: BASE, ...extra }),
      returnHeaders: true,
    });
    return (res.headers.get("set-cookie") ?? "")
      .split(/,(?=\s*[\w-]+=)/)
      .map((c) => c.split(";")[0].trim())
      .join("; ");
  }

  it("rejects a non-https avatar via /update-user and accepts https", async () => {
    const cookie = await signInCustomer();
    const h = () => new Headers({ cookie, origin: BASE });
    for (const image of ["javascript:alert(1)", "http://example.com/a.png"]) {
      await expect(
        auth.api.updateUser({ body: { image }, headers: h() }),
      ).rejects.toThrow(/https/);
    }
    await auth.api.updateUser({
      body: { image: "https://cdn.example.com/me.png" },
      headers: h(),
    });
    expect(
      (
        sqlite.prepare("SELECT image FROM users WHERE id = 'c2'").get() as {
          image: string | null;
        }
      ).image,
    ).toBe("https://cdn.example.com/me.png");
  });

  it("records cf-connecting-ip, not a client-supplied x-forwarded-for", async () => {
    await signInCustomer({
      "cf-connecting-ip": "203.0.113.9",
      "x-forwarded-for": "10.6.6.6",
    });
    const row = sqlite
      .prepare("SELECT ip_address AS ip FROM sessions WHERE user_id = 'c2'")
      .get() as { ip: string | null };
    expect(row.ip).toBe("203.0.113.9");
  });
});

describe("invitations", () => {
  it("keeps one pending invitation per email", async () => {
    insertUser("sa", "sa@example.com", "super_admin");
    const first = await createInvitation(d1, {
      email: "New@Example.com",
      role: "author",
      createdBy: "sa",
    });
    const second = await createInvitation(d1, {
      email: "new@example.com",
      role: "editor",
      createdBy: "sa",
    });
    const pending = await listPendingInvitationsForEmail(d1, "new@example.com");
    expect(pending.map((p) => p.id)).toEqual([second.id]);
    expect(pending[0].role).toBe("editor");
    expect(
      count(
        "SELECT count(*) AS n FROM invitations WHERE token = ?",
        first.token,
      ),
    ).toBe(0);
  });
});
