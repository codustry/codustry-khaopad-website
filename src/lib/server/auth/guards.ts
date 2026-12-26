/**
 * Small request/identity guards shared by the Better Auth config, the
 * /api/auth handler and `hooks.server.ts`.
 *
 * Kept free of `$app/*`, SvelteKit and Worker bindings (the one D1 helper
 * takes the binding as an argument) so each rule is unit-testable on its
 * own.
 */
import { hasRole } from "./permissions";
import type { AuthUser, UserRole } from "./types";

// ─── Public sign-up over HTTP ──────────────────────────────

/**
 * Is this an `/api/auth/sign-up/*` request?
 *
 * Accounts are only ever created on the server: the one-time first-admin
 * page (`/admin/signup`), invitation links (`/admin/invite/[token]`) and
 * the customer email-OTP sign-in. The first two call
 * `auth.api.signUpEmail()` in-process, which never passes through the
 * HTTP handler, so refusing these paths at the handler closes public
 * self-registration without touching either flow.
 *
 * Normalised before matching (case, repeated and trailing slashes,
 * percent-encoding) so a cosmetic variant of the path cannot slip past
 * while still reaching Better Auth's router.
 */
export function isPublicSignUpPath(pathname: string): boolean {
  let p = pathname;
  try {
    p = decodeURIComponent(p);
  } catch {
    // Malformed escapes: match on the raw string.
  }
  p = p
    .toLowerCase()
    .replace(/\/{2,}/g, "/")
    .replace(/\/+$/, "");
  return /(^|\/)sign-up(\/|$)/.test(p);
}

/** 403 answer for a refused public sign-up. */
export function signUpClosedResponse(): Response {
  return new Response(
    JSON.stringify({
      code: "SIGN_UP_DISABLED",
      message: "Sign-up is closed. Ask an admin to invite you.",
    }),
    {
      status: 403,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
      },
    },
  );
}

// ─── Email OTP: customers only ─────────────────────────────

/**
 * Staff accounts (author and above) sign in with their password. The
 * email-OTP sign-in exists for storefront customers; letting it mint a
 * session for a staff address would turn "can read that mailbox" into
 * "is staff", skipping the password entirely.
 */
export function isOtpBlockedForRole(role: string | null | undefined): boolean {
  if (!role) return false;
  return hasRole({ role: role as UserRole } as AuthUser, "author");
}

/** Role of the user with this (case-insensitive) email, or null. */
export async function findRoleByEmail(
  d1: D1Database,
  email: string,
): Promise<string | null> {
  const normalised = email.trim().toLowerCase();
  if (!normalised) return null;
  const row = await d1
    .prepare("SELECT role FROM users WHERE lower(email) = ? LIMIT 1")
    .bind(normalised)
    .first<{ role: string }>();
  return row?.role ?? null;
}

// ─── Avatar / image URL ────────────────────────────────────

export const MAX_AVATAR_URL_LENGTH = 2048;

/**
 * Avatar rule, shared by the profile form and Better Auth's own writes
 * (`/update-user`, the OTP sign-in's `image` field): blank clears it;
 * anything else must be an absolute https:// URL of at most 2048
 * characters. The value is rendered in `<img src>` on /admin/users, so a
 * non-https scheme or an oversized value must never be stored.
 */
export function isValidAvatarUrl(value: unknown): boolean {
  if (value === null || value === undefined || value === "") return true;
  if (typeof value !== "string") return false;
  if (value.length > MAX_AVATAR_URL_LENGTH) return false;
  if (!value.startsWith("https://")) return false;
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}

// ─── Admin surface: state-changing requests ────────────────

/**
 * /admin pages that take unauthenticated POSTs by design: they serve
 * people who cannot sign in yet. Mirrors PUBLIC_CMS_PATHS in the admin
 * layout.
 */
const PUBLIC_ADMIN_WRITE_PATHS = new Set([
  "/admin/login",
  "/admin/signup",
  "/admin/forgot-password",
  "/admin/reset-password",
]);

/**
 * Should a request to the admin surface be refused before routing?
 *
 * The admin layout's staff gate lives in its `load`, and SvelteKit runs a
 * form action WITHOUT running any load first. So an action that only
 * checks `locals.user` is open to any signed-in account, customers
 * included. This refuses every non-GET/HEAD request under /admin/* from
 * anyone below `author`, except the pre-auth pages above and invitation
 * links. Per-action role checks still apply on top.
 */
export function isBlockedAdminWrite(
  method: string,
  pathname: string,
  user: Pick<AuthUser, "role"> | null | undefined,
): boolean {
  const m = method.toUpperCase();
  if (m === "GET" || m === "HEAD" || m === "OPTIONS") return false;
  if (pathname !== "/admin" && !pathname.startsWith("/admin/")) return false;
  const path =
    pathname.length > 1 && pathname.endsWith("/")
      ? pathname.slice(0, -1)
      : pathname;
  if (PUBLIC_ADMIN_WRITE_PATHS.has(path)) return false;
  if (path.startsWith("/admin/invite/")) return false;
  return !hasRole((user ?? null) as AuthUser | null, "author");
}

// ─── HTTPS ─────────────────────────────────────────────────

/**
 * One year, subdomains included, no `preload`: preloading is a one-way
 * commitment each deployer should opt into deliberately.
 */
export const HSTS_VALUE = "max-age=31536000; includeSubDomains";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** IPv4 literal or bracketed IPv6 literal (a LAN `wrangler dev`, not a site). */
function isIpLiteral(hostname: string): boolean {
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(hostname) || hostname.startsWith("[");
}

/**
 * The https:// URL a plain-http request should be redirected to, or null
 * when none applies: already https, `vite dev`, or a local / IP-literal
 * host (`wrangler dev` on 127.0.0.1 or a LAN address has no certificate).
 */
export function httpsRedirectTarget(url: URL, isDev: boolean): string | null {
  if (isDev) return null;
  if (url.protocol !== "http:") return null;
  const host = url.hostname;
  if (
    LOCAL_HOSTS.has(host) ||
    host.endsWith(".localhost") ||
    isIpLiteral(host)
  ) {
    return null;
  }
  const target = new URL(url.href);
  target.protocol = "https:";
  target.port = "";
  return target.href;
}
