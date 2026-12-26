import { describe, expect, it } from "vitest";
import {
  DEFAULT_LOCAL_DB,
  PUBLISHED_DEMO_PASSWORD,
  SEED_BODIES,
  SEED_USER,
  buildCoreSeedSql,
  checkDemoUserRemote,
  resolveSeedTarget,
  sqlLiteral,
} from "./safety";

describe("resolveSeedTarget", () => {
  it("defaults to the local database", () => {
    expect(resolveSeedTarget([], {})).toEqual({
      ok: true,
      remote: false,
      dbName: DEFAULT_LOCAL_DB,
    });
  });

  it("honours D1_DB_NAME locally", () => {
    expect(resolveSeedTarget([], { D1_DB_NAME: "other-db" })).toMatchObject({
      ok: true,
      remote: false,
      dbName: "other-db",
    });
  });

  it("refuses --remote without --allow-remote", () => {
    const r = resolveSeedTarget(["--remote"], { D1_DB_NAME: "x-staging" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/--allow-remote/);
  });

  it("refuses --remote without an explicit D1_DB_NAME", () => {
    const r = resolveSeedTarget(["--remote", "--allow-remote"], {});
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/D1_DB_NAME/);
    expect(
      resolveSeedTarget(["--remote", "--allow-remote"], { D1_DB_NAME: "  " })
        .ok,
    ).toBe(false);
  });

  it("allows --remote with both the flag and a database name", () => {
    expect(
      resolveSeedTarget(["--remote", "--allow-remote"], {
        D1_DB_NAME: "site-db-staging",
      }),
    ).toEqual({ ok: true, remote: true, dbName: "site-db-staging" });
  });
});

describe("buildCoreSeedSql", () => {
  // Statements only: the leading `--` comments explain the rules in
  // words that would otherwise match the assertions below.
  const sql = buildCoreSeedSql("2026-01-01T00:00:00.000Z")
    .split("\n")
    .filter((line) => !line.startsWith("--"))
    .join("\n");

  it("never creates a super_admin or admin", () => {
    expect(SEED_USER.role).toBe("author");
    expect(sql).not.toMatch(/super_admin/);
    expect(sql).not.toMatch(/'admin'/);
    expect(sql).toContain(`'${SEED_USER.role}'`);
  });

  it("creates no password credential", () => {
    expect(sql).not.toMatch(/INSERT[^;]*INTO accounts/i);
  });

  it("stores real newlines, not a literal backslash-n", () => {
    expect(sql).not.toContain("\\n");
    expect(sql).toContain(sqlLiteral(SEED_BODIES.en));
    expect(SEED_BODIES.en).toContain("\n\n");
  });

  it("does not repeat the title as a markdown h1 in the body", () => {
    for (const body of Object.values(SEED_BODIES)) {
      expect(body).not.toMatch(/^#\s/m);
    }
  });

  it("is idempotent (INSERT OR IGNORE only)", () => {
    const inserts = sql.match(/INSERT\b[^\n]*/g) ?? [];
    expect(inserts.length).toBe(3);
    for (const line of inserts) expect(line).toMatch(/^INSERT OR IGNORE /);
  });
});

describe("sqlLiteral", () => {
  it("doubles single quotes", () => {
    expect(sqlLiteral("it's")).toBe("'it''s'");
  });
});

describe("checkDemoUserRemote", () => {
  const base = {
    remote: true,
    password: "a-fresh-password",
    passwordExplicit: true,
    dbName: "site-db-staging",
  };

  it("does nothing for a local database", () => {
    expect(
      checkDemoUserRemote({
        ...base,
        remote: false,
        password: PUBLISHED_DEMO_PASSWORD,
        passwordExplicit: false,
      }),
    ).toEqual({ warnings: [] });
  });

  it("refuses a remote demo account without an explicit password", () => {
    const r = checkDemoUserRemote({
      ...base,
      password: PUBLISHED_DEMO_PASSWORD,
      passwordExplicit: false,
    });
    expect(r.error).toMatch(/DEMO_PASSWORD/);
  });

  it("refuses the published password even when passed explicitly", () => {
    const r = checkDemoUserRemote({
      ...base,
      password: PUBLISHED_DEMO_PASSWORD,
    });
    expect(r.error).toBeDefined();
  });

  it("allows an explicit password on a staging or demo database", () => {
    expect(checkDemoUserRemote(base)).toEqual({ warnings: [] });
    expect(checkDemoUserRemote({ ...base, dbName: "site-db-demo" })).toEqual({
      warnings: [],
    });
  });

  it("warns when the database is not named -staging or -demo", () => {
    const r = checkDemoUserRemote({ ...base, dbName: "site-db" });
    expect(r.error).toBeUndefined();
    expect(r.warnings).toHaveLength(1);
  });
});
