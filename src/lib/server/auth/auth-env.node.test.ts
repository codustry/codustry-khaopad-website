/**
 * #214 — every createAuth() call site must build its env with
 * authEnvFrom(), so none can silently drop RESEND_* again.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { authEnvFrom } from "./index";

const root = new URL("../../../", import.meta.url).pathname;
function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name !== "paraglide") walk(p, out);
    } else if (/\.ts$/.test(name) && !/\.test\.ts$/.test(name)) out.push(p);
  }
  return out;
}

describe("createAuth call sites (#214)", () => {
  const callers = walk(root).filter(
    (f) =>
      !f.endsWith("lib/server/auth/index.ts") &&
      readFileSync(f, "utf8").includes("createAuth("),
  );

  it("finds the call sites", () => {
    expect(callers.length).toBeGreaterThanOrEqual(7);
  });

  it("every one passes authEnvFrom(...)", () => {
    const offenders = callers.filter(
      (f) =>
        !/createAuth\([\w.]+\.DB, authEnvFrom\([\w.]+\)\)/.test(
          readFileSync(f, "utf8"),
        ),
    );
    expect(offenders).toEqual([]);
  });

  it("authEnvFrom carries the Resend keys", () => {
    const env = authEnvFrom({
      BETTER_AUTH_SECRET: "s",
      BETTER_AUTH_URL: "u",
      RESEND_API_KEY: "k",
      RESEND_FROM: "f",
    });
    expect(env).toMatchObject({ RESEND_API_KEY: "k", RESEND_FROM: "f" });
  });
});

describe("seed output stays out of drizzle/ (#212)", () => {
  it("scripts/seed.ts writes to .seed/", () => {
    const src = readFileSync(join(root, "../scripts/seed.ts"), "utf8");
    expect(src).toMatch(/join\(process\.cwd\(\), "\.seed"\)/);
    expect(src).not.toMatch(/join\(process\.cwd\(\), "drizzle"\)/);
  });
});
