/**
 * Pure helpers for the seed scripts in `scripts/`.
 *
 * They live here (not in the scripts) so the safety rules have unit
 * tests: a seed script writes straight into a D1 database with
 * `wrangler d1 execute`, and the remote target is a real site.
 *
 * Rules:
 *
 * - A seed is LOCAL unless `--remote` is passed, and `--remote` is
 *   refused unless `--allow-remote` is passed too and `D1_DB_NAME` names
 *   the database explicitly. There is no default remote database.
 * - The core seed never creates a privileged account. Its sample user is
 *   an `author` with no password: it owns the sample article and nothing
 *   else. A seeded `super_admin` would close the /admin/signup bootstrap
 *   (sign-up is only open while no super_admin exists) and leave a site
 *   whose only super admin cannot sign in.
 * - The demo-user seed refuses `--remote` with the password published in
 *   the README; a remote demo account needs an explicit password.
 */

export type SeedTarget =
  { ok: true; remote: boolean; dbName: string } | { ok: false; error: string };

export const DEFAULT_LOCAL_DB = "khaopad-db";

/**
 * Decide where a seed script writes. `script` is the package.json
 * script name, used in the error text.
 */
export function resolveSeedTarget(
  argv: readonly string[],
  env: { D1_DB_NAME?: string },
  script = "db:seed",
): SeedTarget {
  const remote = argv.includes("--remote");
  const dbName = env.D1_DB_NAME?.trim() ?? "";
  if (!remote) {
    return { ok: true, remote: false, dbName: dbName || DEFAULT_LOCAL_DB };
  }
  if (!argv.includes("--allow-remote")) {
    return {
      ok: false,
      error:
        `Refusing to seed a REMOTE database without --allow-remote.\n` +
        `Seed data is sample content; it does not belong on a live site.\n` +
        `If you really mean it (e.g. a staging or demo database):\n` +
        `  D1_DB_NAME=<db> pnpm ${script} -- --remote --allow-remote`,
    };
  }
  if (!dbName) {
    return {
      ok: false,
      error:
        `Refusing to seed a REMOTE database without D1_DB_NAME.\n` +
        `Name the target database explicitly:\n` +
        `  D1_DB_NAME=<db> pnpm ${script} -- --remote --allow-remote`,
    };
  }
  return { ok: true, remote: true, dbName };
}

/** SQLite string literal: doubles embedded single quotes. */
export function sqlLiteral(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

export const SEED_USER = {
  id: "seed_user_author",
  name: "Seed Author",
  email: "seed-author@khaopad.local",
  role: "author",
} as const;

export const SEED_ARTICLE_ID = "seed_article_hello";

/**
 * Sample article bodies. Real newlines (not the two characters `\n`:
 * SQLite does not unescape string literals), and no leading `# ` heading,
 * because the article page already renders the title as the page's h1.
 */
export const SEED_BODIES = {
  en: "Welcome to your new CMS.\n\nEdit me in the admin panel.",
  th: "ยินดีต้อนรับสู่ CMS ใหม่ของคุณ\n\nแก้ไขได้ในหน้าแอดมิน",
} as const;

/** SQL for the core seed. Idempotent: every statement is INSERT OR IGNORE. */
export function buildCoreSeedSql(now: string): string {
  const u = SEED_USER;
  const a = SEED_ARTICLE_ID;
  const n = sqlLiteral(now);
  return `
-- Khao Pad seed data (safe to re-run: uses INSERT OR IGNORE).
-- The sample user is an author with no password. It cannot sign in and
-- does not count as a super_admin, so /admin/signup stays open for the
-- first real account.

INSERT OR IGNORE INTO users (id, name, email, email_verified, role, created_at, updated_at)
VALUES (${sqlLiteral(u.id)}, ${sqlLiteral(u.name)}, ${sqlLiteral(u.email)}, 1, ${sqlLiteral(u.role)}, ${n}, ${n});

INSERT OR IGNORE INTO articles (id, slug, author_id, status, published_at, created_at, updated_at)
VALUES (${sqlLiteral(a)}, 'hello-khao-pad', ${sqlLiteral(u.id)}, 'published', ${n}, ${n}, ${n});

INSERT OR IGNORE INTO article_localizations (id, article_id, locale, title, excerpt, body)
VALUES
  (${sqlLiteral(`${a}_en`)}, ${sqlLiteral(a)}, 'en', 'Hello from Khao Pad',
   'Your first article, served from Cloudflare D1.',
   ${sqlLiteral(SEED_BODIES.en)}),
  (${sqlLiteral(`${a}_th`)}, ${sqlLiteral(a)}, 'th', 'สวัสดีจาก Khao Pad',
   'บทความแรกของคุณ จาก Cloudflare D1',
   ${sqlLiteral(SEED_BODIES.th)});
`.trim();
}

/** The demo password documented in the README. Public knowledge. */
export const PUBLISHED_DEMO_PASSWORD = "KhaoPadDemo!2026";

/**
 * Checks for `scripts/seed-demo-user.ts` against a remote database.
 * Returns an error to stop on, plus warnings to print.
 */
export function checkDemoUserRemote(opts: {
  remote: boolean;
  password: string;
  passwordExplicit: boolean;
  dbName: string;
}): { error?: string; warnings: string[] } {
  const warnings: string[] = [];
  if (!opts.remote) return { warnings };
  if (!opts.passwordExplicit || opts.password === PUBLISHED_DEMO_PASSWORD) {
    return {
      warnings,
      error:
        `Refusing to create a demo account on a REMOTE database with the ` +
        `password published in the README.\n` +
        `Set one explicitly: DEMO_PASSWORD='<new password>' (or --password).`,
    };
  }
  if (!/-(staging|demo)$/.test(opts.dbName)) {
    warnings.push(
      `Database "${opts.dbName}" does not look like a staging or demo ` +
        `database (no -staging / -demo suffix). A demo account on a live ` +
        `site is a standing way in.`,
    );
  }
  return { warnings };
}
