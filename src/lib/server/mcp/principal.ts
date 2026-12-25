/**
 * Who an MCP call acts as.
 *
 * - OAuth token (`kp_oat_…`): the admin user who approved the connection,
 *   re-read on EVERY call — a deleted or demoted user loses access at once.
 * - API key: acts as its creator (scopes ∩ the creator's role now). A key
 *   with no creator only reaches published content.
 *
 * Mirrors Tonbab's MCP access model so both products behave the same.
 */
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { users } from "$lib/server/content/schema";
import type { ContentProvider } from "$lib/server/content/types";
import type { AuthUser, UserRole } from "$lib/server/auth/types";
import { hasRole } from "$lib/server/auth/permissions";
import { ACCESS_TOKEN_PREFIX, OAuthStore, type OAuthScope } from "./oauth";

export interface McpPrincipal {
  via: "oauth" | "apikey";
  /** Null only for an API key without a (still existing) creator. */
  user: AuthUser | null;
  /** OAuth consent scopes (null for API keys). */
  oauthScopes: OAuthScope[] | null;
  /** API key scopes (null for OAuth). */
  keyScopes: string[] | null;
  /** Shown in audit logs as `mcp:<clientName>`. */
  clientName: string;
  credentialId: string;
}

export type ResolveResult =
  | { ok: true; principal: McpPrincipal }
  | { ok: false; reason: "missing" | "invalid" };

/** Content read scopes that the `*:read` wildcard covers (never admin scopes). */
const CONTENT_READ_SCOPES = new Set([
  "articles:read",
  "categories:read",
  "tags:read",
  "pages:read",
]);

export function keyAllows(
  granted: readonly string[],
  required: string,
): boolean {
  if (granted.includes(required)) return true;
  return CONTENT_READ_SCOPES.has(required) && granted.includes("*:read");
}

async function loadUser(d1: D1Database, id: string): Promise<AuthUser | null> {
  const row = await drizzle(d1)
    .select()
    .from(users)
    .where(eq(users.id, id))
    .get();
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    emailVerified: !!row.emailVerified,
    image: row.image ?? null,
    role: row.role as UserRole,
    createdAt: String(row.createdAt),
    updatedAt: String(row.updatedAt),
  };
}

export async function resolvePrincipal(opts: {
  request: Request;
  d1: D1Database;
  content: ContentProvider;
  resource: string;
  store?: OAuthStore;
}): Promise<ResolveResult> {
  const header = opts.request.headers.get("authorization") ?? "";
  const match = header.match(/^Bearer\s+(\S+)\s*$/i);
  if (!match) return { ok: false, reason: "missing" };
  const token = match[1];

  if (token.startsWith(ACCESS_TOKEN_PREFIX)) {
    const store = opts.store ?? new OAuthStore(opts.d1);
    const access = await store.verifyAccessToken(token, opts.resource);
    if (!access) return { ok: false, reason: "invalid" };
    const user = await loadUser(opts.d1, access.userId);
    // Customers (and deleted users) never reach the admin tools.
    if (!user || !hasRole(user, "author"))
      return { ok: false, reason: "invalid" };
    return {
      ok: true,
      principal: {
        via: "oauth",
        user,
        oauthScopes: access.scopes,
        keyScopes: null,
        clientName: access.clientName,
        credentialId: access.grantId,
      },
    };
  }

  const key = await opts.content.authenticateApiKey(token);
  if (!key) return { ok: false, reason: "invalid" };
  let user: AuthUser | null = null;
  if (key.createdBy) {
    user = await loadUser(opts.d1, key.createdBy);
    // A key whose creator left the admin team is dead, like Tonbab's.
    if (!user || !hasRole(user, "author"))
      return { ok: false, reason: "invalid" };
  }
  return {
    ok: true,
    principal: {
      via: "apikey",
      user,
      oauthScopes: null,
      keyScopes: key.scopes as string[],
      clientName: `api-key:${key.label}`.slice(0, 80),
      credentialId: key.id,
    },
  };
}

/** Role check that treats a creator-less key as "no role". */
export function principalHasRole(
  p: McpPrincipal,
  min: UserRole | null,
): boolean {
  if (min === null) return true;
  return hasRole(p.user, min);
}
