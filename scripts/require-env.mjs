#!/usr/bin/env node
/**
 * Refuses to run a remote command without an explicit environment.
 *
 * The top-level config in wrangler.toml is for local development only:
 * its D1 / KV ids are placeholders and it is not the staging or the
 * production Worker. A bare `wrangler deploy` or
 * `wrangler d1 migrations apply <db> --remote` (no `--env`) targets that
 * config, so `pnpm run deploy` and `pnpm db:migrate:remote` point here
 * instead of guessing an environment.
 *
 * Usage (from package.json): node scripts/require-env.mjs <script-name>
 */
const script = process.argv[2] ?? "this script";

console.error(
  `\n[${script}] refusing to run without an explicit environment.\n\n` +
    `  The top-level wrangler.toml config is for local development only\n` +
    `  (placeholder ids). Pick the target environment:\n\n` +
    `    pnpm run ${script}:staging\n` +
    `    pnpm run ${script}:production\n\n` +
    `  See docs/DEPLOYMENT.md ("Deploy and migration scripts").\n`,
);
process.exit(1);
