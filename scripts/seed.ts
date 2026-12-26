/**
 * Seed script — inserts a sample author and one published article into
 * D1 via `wrangler d1 execute`.
 *
 * Usage:
 *   pnpm db:seed                    # seed local D1 (default)
 *   D1_DB_NAME=<db> pnpm db:seed -- --remote --allow-remote
 *                                   # seed a remote D1 (staging/demo only)
 *
 * This is a *minimal* seed for development and demos. The sample user is
 * an `author` with no password (no `accounts` row): it owns the sample
 * article and cannot sign in. It is deliberately NOT a super_admin, so
 * the /admin/signup bootstrap stays open for the first real account.
 * Remote seeding needs both flags and an explicit D1_DB_NAME — see
 * `src/lib/server/seed/safety.ts` for the rules and their tests.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  buildCoreSeedSql,
  resolveSeedTarget,
} from "../src/lib/server/seed/safety";

const target = resolveSeedTarget(process.argv.slice(2), process.env);
if (!target.ok) {
  console.error(`[seed] ${target.error}`);
  process.exit(1);
}
const { remote, dbName } = target;

const sql = buildCoreSeedSql(new Date().toISOString());

// Not drizzle/: every *.sql there is read as a MIGRATION — by wrangler
// and by the test harnesses — so a seed file there polluted the test
// fixtures (#212). .seed/ is gitignored build output.
const outDir = join(process.cwd(), ".seed");
mkdirSync(outDir, { recursive: true });
const outFile = join(outDir, "seed.sql");
writeFileSync(outFile, sql + "\n");

console.log(`[seed] wrote ${outFile}`);
console.log(
  `[seed] applying to ${remote ? "REMOTE" : "LOCAL"} D1 (${dbName})…`,
);

try {
  execFileSync(
    "npx",
    [
      "wrangler",
      "d1",
      "execute",
      dbName,
      remote ? "--remote" : "--local",
      `--file=${outFile}`,
    ],
    { stdio: "inherit" },
  );
  console.log("[seed] done.");
} catch (err) {
  console.error("[seed] failed:", err instanceof Error ? err.message : err);
  process.exit(1);
}
