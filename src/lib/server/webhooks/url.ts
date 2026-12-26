/**
 * Webhook target URL validation.
 *
 * One check shared by the admin `create` and `update` actions and by the
 * dispatcher itself, so a row stored before these rules existed (or
 * written by another path) is still checked before every delivery.
 * `update` previously skipped validation entirely.
 *
 * Rules:
 *   - must parse as an absolute URL;
 *   - `https:` only; `http:` is accepted only with `allowHttp` (local
 *     development, and legacy rows at dispatch time — see dispatcher);
 *   - no credentials in the URL;
 *   - host must not be `localhost`, `*.localhost`, `*.local` or
 *     `*.internal`, or a single-label name;
 *   - host must not be an IP literal (IPv4 in any notation, or IPv6);
 *   - host must not be one of this site's own hosts (no self-delivery).
 *
 * This is a static check of the configured string, not DNS-level SSRF
 * protection: a hostname that later resolves to a private address is not
 * caught here. The dispatcher also refuses to follow redirects, so a
 * valid URL cannot bounce a delivery somewhere these rules would refuse.
 */
export type WebhookUrlResult =
  { ok: true; url: string } | { ok: false; error: string };

export interface WebhookUrlOptions {
  /** Accept plain `http:` (local development / legacy rows). */
  allowHttp?: boolean;
  /** This site's hostnames, compared case-insensitively, port ignored. */
  siteHosts?: ReadonlyArray<string>;
}

const BLOCKED_HOST_SUFFIXES = [".localhost", ".local", ".internal"];

function isIpLiteral(host: string): boolean {
  // URL() normalises IPv6 to "[...]" and IPv4 shorthand / hex / octal
  // forms ("0x7f.1", "2130706433") to dotted decimal.
  if (host.startsWith("[")) return true;
  return /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host);
}

function normaliseHost(host: string): string {
  let h = host.trim().toLowerCase();
  if (h.startsWith("[")) h = h.slice(0, h.indexOf("]") + 1);
  else if (h.includes(":")) h = h.slice(0, h.lastIndexOf(":"));
  return h.replace(/\.$/, "");
}

export function validateWebhookUrl(
  raw: string,
  opts: WebhookUrlOptions = {},
): WebhookUrlResult {
  const value = raw.trim();
  if (!value) return { ok: false, error: "URL is required." };

  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return { ok: false, error: "URL is not valid." };
  }

  const httpOk = parsed.protocol === "http:" && opts.allowHttp;
  if (parsed.protocol !== "https:" && !httpOk) {
    return { ok: false, error: "URL must start with https://" };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: "URL must not contain credentials." };
  }

  const host = parsed.hostname.toLowerCase().replace(/\.$/, "");
  if (!host) return { ok: false, error: "URL must have a host." };
  if (
    host === "localhost" ||
    BLOCKED_HOST_SUFFIXES.some((s) => host.endsWith(s))
  ) {
    return { ok: false, error: "URL must not point at a local host." };
  }
  if (isIpLiteral(host)) {
    return {
      ok: false,
      error: "URL must use a hostname, not an IP address.",
    };
  }
  if (!host.includes(".")) {
    return { ok: false, error: "URL must use a fully qualified hostname." };
  }
  const own = (opts.siteHosts ?? []).filter(Boolean).map(normaliseHost);
  if (own.includes(host)) {
    return { ok: false, error: "URL must not point at this site." };
  }

  return { ok: true, url: value };
}

/** This site's hostnames: the request host plus configured site URLs. */
export function siteHostsFrom(
  requestUrl: URL,
  env?: { PUBLIC_SITE_URL?: string } | null,
): string[] {
  const hosts = [requestUrl.hostname];
  if (env?.PUBLIC_SITE_URL) {
    try {
      hosts.push(new URL(env.PUBLIC_SITE_URL).hostname);
    } catch {
      /* ignore malformed config */
    }
  }
  return hosts;
}
