/**
 * `X-Cron-Secret` check for scheduled endpoints (the same rule as
 * /api/shop/cron/sweep and /api/telemetry/cron): the header must equal
 * CRON_SECRET, compared in constant time. `?token=` is still accepted
 * for URL-only schedulers but logged, since query strings end up in
 * logs. No CRON_SECRET configured = always refused.
 */
export function hasCronSecret(
  request: Request,
  env: { CRON_SECRET?: string },
  tag = "cron",
): boolean {
  const header = request.headers.get("x-cron-secret") ?? "";
  const query = new URL(request.url).searchParams.get("token") ?? "";
  const token = header || query;
  if (header === "" && query) {
    console.warn(
      `[${tag}] secret received via query string — prefer X-Cron-Secret header (query values are logged)`,
    );
  }
  const expected = env.CRON_SECRET ?? "";
  if (!expected || token.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < token.length; i++) {
    diff |= token.charCodeAt(i) ^ expected.charCodeAt(i);
  }
  return diff === 0;
}
