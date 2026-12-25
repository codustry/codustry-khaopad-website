/**
 * OAuth 2.1 authorization server for the MCP endpoint.
 *
 * - Dynamic Client Registration (RFC 7591), public + confidential clients.
 * - Authorization code + PKCE S256 (required), single-use codes that live
 *   10 minutes and are bound to client, redirect URI and resource.
 * - Access tokens (1 h) and refresh tokens (60 d), stored as SHA-256 only.
 * - Refresh rotation: every refresh issues a new pair; presenting a
 *   spent refresh token again revokes the whole grant (reuse detection,
 *   OAuth 2.1 §4.3.1).
 * - Tokens are audience-bound to the resource URL (`<origin>/mcp`).
 *
 * The consent step itself (who the user is, approve / deny) lives in
 * /admin/oauth/authorize so it reuses the normal admin session.
 */
import { and, desc, eq, isNull, lt } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { nanoid } from "nanoid";
import {
  randomToken,
  sha256Hex,
  timingSafeEqual,
  verifyPkceS256,
} from "./crypto";
import {
  oauthClients,
  oauthCodes,
  oauthGrants,
  type OAuthClient,
} from "./schema";

export const ACCESS_TOKEN_PREFIX = "kp_oat_";
export const REFRESH_TOKEN_PREFIX = "kp_ort_";
export const ACCESS_TTL_SECONDS = 60 * 60;
export const REFRESH_TTL_SECONDS = 60 * 60 * 24 * 60;
export const CODE_TTL_SECONDS = 10 * 60;

/** OAuth scopes a client can ask for. Tools are further limited by role. */
export const OAUTH_SCOPES = ["mcp:read", "mcp:write"] as const;
export type OAuthScope = (typeof OAUTH_SCOPES)[number];

export class OAuthError extends Error {
  constructor(
    readonly code:
      | "invalid_request"
      | "invalid_client"
      | "invalid_grant"
      | "unauthorized_client"
      | "unsupported_grant_type"
      | "invalid_scope"
      | "invalid_redirect_uri"
      | "invalid_client_metadata",
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

/** Parse a space-separated scope string; unknown scopes are dropped. Default: read only. */
export function parseScopes(raw: string | null | undefined): OAuthScope[] {
  const asked = (raw ?? "").split(/\s+/).filter(Boolean);
  const known = asked.filter((s): s is OAuthScope =>
    (OAUTH_SCOPES as readonly string[]).includes(s),
  );
  const out = new Set<OAuthScope>(known.length ? known : ["mcp:read"]);
  // Write access always implies read access.
  if (out.has("mcp:write")) out.add("mcp:read");
  return OAUTH_SCOPES.filter((s) => out.has(s));
}

/**
 * Redirect URIs: https anywhere, or http only on a loopback host (native
 * and CLI clients, RFC 8252). No fragments.
 */
export function isAllowedRedirectUri(uri: string): boolean {
  let u: URL;
  try {
    u = new URL(uri);
  } catch {
    return false;
  }
  if (u.hash) return false;
  if (u.protocol === "https:") return true;
  if (u.protocol === "http:") {
    return ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
  }
  // Private-use schemes for native apps (e.g. cursor://, vscode://).
  return /^[a-z][a-z0-9+.-]*\.[a-z0-9+.-]+:$|^(cursor|vscode|claude):$/.test(
    u.protocol,
  );
}

function iso(secondsFromNow: number, now = Date.now()): string {
  return new Date(now + secondsFromNow * 1000).toISOString();
}

export interface RegisteredClient {
  client_id: string;
  client_secret?: string;
  client_name: string;
  redirect_uris: string[];
  token_endpoint_auth_method: string;
  grant_types: string[];
  response_types: string[];
  client_id_issued_at: number;
}

export interface IssuedTokens {
  access_token: string;
  token_type: "Bearer";
  expires_in: number;
  refresh_token: string;
  scope: string;
}

export interface VerifiedAccess {
  grantId: string;
  clientId: string;
  clientName: string;
  userId: string;
  scopes: OAuthScope[];
}

export class OAuthStore {
  private readonly db;
  constructor(
    d1: D1Database,
    private readonly now: () => number = Date.now,
  ) {
    this.db = drizzle(d1);
  }

  // ─── Clients ─────────────────────────────────────────────

  async registerClient(
    meta: Record<string, unknown>,
  ): Promise<RegisteredClient> {
    const uris = Array.isArray(meta.redirect_uris) ? meta.redirect_uris : [];
    if (
      uris.length === 0 ||
      uris.length > 10 ||
      !uris.every(
        (u) =>
          typeof u === "string" && u.length <= 2000 && isAllowedRedirectUri(u),
      )
    ) {
      throw new OAuthError(
        "invalid_redirect_uri",
        "redirect_uris must be 1-10 https (or loopback http) URLs without fragments",
      );
    }
    const method =
      typeof meta.token_endpoint_auth_method === "string"
        ? meta.token_endpoint_auth_method
        : "none";
    if (
      !["none", "client_secret_post", "client_secret_basic"].includes(method)
    ) {
      throw new OAuthError(
        "invalid_client_metadata",
        "token_endpoint_auth_method must be none, client_secret_post or client_secret_basic",
      );
    }
    const grantTypes = Array.isArray(meta.grant_types)
      ? meta.grant_types
      : ["authorization_code", "refresh_token"];
    if (
      !grantTypes.every(
        (g) => g === "authorization_code" || g === "refresh_token",
      )
    ) {
      throw new OAuthError(
        "invalid_client_metadata",
        "only authorization_code and refresh_token grants are supported",
      );
    }
    const rawName =
      typeof meta.client_name === "string" ? meta.client_name : "";
    const name =
      [...rawName]
        .filter((c) => c.charCodeAt(0) >= 0x20)
        .join("")
        .trim()
        .slice(0, 80) || "MCP client";
    const id = `kp_client_${nanoid(24)}`;
    const secret = method === "none" ? undefined : randomToken("kp_cs_");
    const issuedAt = Math.floor(this.now() / 1000);
    await this.db.insert(oauthClients).values({
      id,
      name,
      redirectUris: JSON.stringify(uris),
      tokenEndpointAuthMethod: method,
      secretHash: secret ? await sha256Hex(secret) : null,
      createdAt: new Date(this.now()).toISOString(),
    });
    return {
      client_id: id,
      ...(secret ? { client_secret: secret } : {}),
      client_name: name,
      redirect_uris: uris as string[],
      token_endpoint_auth_method: method,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      client_id_issued_at: issuedAt,
    };
  }

  async getClient(clientId: string): Promise<OAuthClient | null> {
    const row = await this.db
      .select()
      .from(oauthClients)
      .where(eq(oauthClients.id, clientId))
      .get();
    return row ?? null;
  }

  redirectUris(client: OAuthClient): string[] {
    try {
      const parsed = JSON.parse(client.redirectUris);
      return Array.isArray(parsed)
        ? parsed.filter((u) => typeof u === "string")
        : [];
    } catch {
      return [];
    }
  }

  /** Confidential clients must present their secret; public clients must not need one. */
  async authenticateClient(
    clientId: string,
    clientSecret: string | null,
  ): Promise<OAuthClient> {
    const client = await this.getClient(clientId);
    if (!client) throw new OAuthError("invalid_client", "unknown client", 401);
    if (client.tokenEndpointAuthMethod !== "none") {
      if (!clientSecret || !client.secretHash) {
        throw new OAuthError(
          "invalid_client",
          "client authentication required",
          401,
        );
      }
      if (!timingSafeEqual(await sha256Hex(clientSecret), client.secretHash)) {
        throw new OAuthError(
          "invalid_client",
          "client authentication failed",
          401,
        );
      }
    }
    return client;
  }

  // ─── Authorization codes ─────────────────────────────────

  async createCode(input: {
    clientId: string;
    userId: string;
    redirectUri: string;
    scopes: OAuthScope[];
    codeChallenge: string;
    resource: string;
  }): Promise<string> {
    const code = randomToken("kp_code_");
    await this.db.insert(oauthCodes).values({
      codeHash: await sha256Hex(code),
      clientId: input.clientId,
      userId: input.userId,
      redirectUri: input.redirectUri,
      scopes: JSON.stringify(input.scopes),
      codeChallenge: input.codeChallenge,
      resource: input.resource,
      expiresAt: iso(CODE_TTL_SECONDS, this.now()),
    });
    // Opportunistic cleanup of long-expired codes.
    await this.db
      .delete(oauthCodes)
      .where(lt(oauthCodes.expiresAt, iso(-CODE_TTL_SECONDS * 6, this.now())));
    return code;
  }

  async exchangeCode(input: {
    client: OAuthClient;
    code: string;
    redirectUri: string;
    codeVerifier: string;
    resource: string;
  }): Promise<IssuedTokens> {
    const codeHash = await sha256Hex(input.code);
    // Claim the code atomically: only one exchange can flip used_at.
    const claimed = await this.db
      .update(oauthCodes)
      .set({ usedAt: new Date(this.now()).toISOString() })
      .where(and(eq(oauthCodes.codeHash, codeHash), isNull(oauthCodes.usedAt)))
      .returning()
      .get();
    if (!claimed)
      throw new OAuthError("invalid_grant", "code is invalid or already used");
    if (claimed.expiresAt < new Date(this.now()).toISOString()) {
      throw new OAuthError("invalid_grant", "code has expired");
    }
    if (claimed.clientId !== input.client.id) {
      throw new OAuthError(
        "invalid_grant",
        "code was issued to another client",
      );
    }
    if (claimed.redirectUri !== input.redirectUri) {
      throw new OAuthError("invalid_grant", "redirect_uri does not match");
    }
    if (claimed.resource !== input.resource) {
      throw new OAuthError("invalid_grant", "resource does not match");
    }
    if (!(await verifyPkceS256(input.codeVerifier, claimed.codeChallenge))) {
      throw new OAuthError("invalid_grant", "PKCE verification failed");
    }
    const scopes = parseScopes(JSON.parse(claimed.scopes).join(" "));
    return this.issueGrant(
      input.client.id,
      claimed.userId,
      scopes,
      claimed.resource,
    );
  }

  private async issueGrant(
    clientId: string,
    userId: string,
    scopes: OAuthScope[],
    resource: string,
  ): Promise<IssuedTokens> {
    const access = randomToken(ACCESS_TOKEN_PREFIX);
    const refresh = randomToken(REFRESH_TOKEN_PREFIX);
    const now = this.now();
    await this.db.insert(oauthGrants).values({
      id: nanoid(),
      clientId,
      userId,
      scopes: JSON.stringify(scopes),
      resource,
      accessHash: await sha256Hex(access),
      accessExpiresAt: iso(ACCESS_TTL_SECONDS, now),
      refreshHash: await sha256Hex(refresh),
      refreshExpiresAt: iso(REFRESH_TTL_SECONDS, now),
      createdAt: new Date(now).toISOString(),
    });
    return {
      access_token: access,
      token_type: "Bearer",
      expires_in: ACCESS_TTL_SECONDS,
      refresh_token: refresh,
      scope: scopes.join(" "),
    };
  }

  // ─── Refresh ─────────────────────────────────────────────

  async refresh(input: {
    client: OAuthClient;
    refreshToken: string;
    resource: string | null;
  }): Promise<IssuedTokens> {
    const hash = await sha256Hex(input.refreshToken);
    const nowIso = new Date(this.now()).toISOString();
    const grant = await this.db
      .select()
      .from(oauthGrants)
      .where(eq(oauthGrants.refreshHash, hash))
      .get();
    if (!grant) {
      // A spent refresh token presented again: revoke that grant.
      const reused = await this.db
        .select({ id: oauthGrants.id })
        .from(oauthGrants)
        .where(eq(oauthGrants.previousRefreshHash, hash))
        .get();
      if (reused) {
        await this.db
          .update(oauthGrants)
          .set({ revokedAt: nowIso })
          .where(eq(oauthGrants.id, reused.id));
      }
      throw new OAuthError("invalid_grant", "refresh token is invalid");
    }
    if (grant.revokedAt)
      throw new OAuthError("invalid_grant", "grant was revoked");
    if (grant.clientId !== input.client.id) {
      throw new OAuthError(
        "invalid_grant",
        "refresh token belongs to another client",
      );
    }
    if (grant.refreshExpiresAt < nowIso) {
      throw new OAuthError("invalid_grant", "refresh token has expired");
    }
    if (input.resource && input.resource !== grant.resource) {
      throw new OAuthError("invalid_grant", "resource does not match");
    }
    const access = randomToken(ACCESS_TOKEN_PREFIX);
    const refresh = randomToken(REFRESH_TOKEN_PREFIX);
    const rotated = await this.db
      .update(oauthGrants)
      .set({
        accessHash: await sha256Hex(access),
        accessExpiresAt: iso(ACCESS_TTL_SECONDS, this.now()),
        refreshHash: await sha256Hex(refresh),
        refreshExpiresAt: iso(REFRESH_TTL_SECONDS, this.now()),
        previousRefreshHash: hash,
      })
      // Compare-and-swap on the old hash so two concurrent refreshes
      // cannot both succeed.
      .where(
        and(eq(oauthGrants.id, grant.id), eq(oauthGrants.refreshHash, hash)),
      )
      .returning({ id: oauthGrants.id })
      .get();
    if (!rotated)
      throw new OAuthError("invalid_grant", "refresh token is invalid");
    const scopes = parseScopes(JSON.parse(grant.scopes).join(" "));
    return {
      access_token: access,
      token_type: "Bearer",
      expires_in: ACCESS_TTL_SECONDS,
      refresh_token: refresh,
      scope: scopes.join(" "),
    };
  }

  // ─── Access token verification ──────────────────────────

  async verifyAccessToken(
    token: string,
    resource: string,
  ): Promise<VerifiedAccess | null> {
    if (!token.startsWith(ACCESS_TOKEN_PREFIX)) return null;
    const hash = await sha256Hex(token);
    const grant = await this.db
      .select()
      .from(oauthGrants)
      .where(eq(oauthGrants.accessHash, hash))
      .get();
    if (!grant || grant.revokedAt) return null;
    const nowIso = new Date(this.now()).toISOString();
    if (grant.accessExpiresAt < nowIso) return null;
    if (grant.resource !== resource) return null;
    const client = await this.getClient(grant.clientId);
    if (!client) return null;
    return {
      grantId: grant.id,
      clientId: grant.clientId,
      clientName: client.name,
      userId: grant.userId,
      scopes: parseScopes(JSON.parse(grant.scopes).join(" ")),
    };
  }

  async touchGrant(grantId: string): Promise<void> {
    try {
      const row = await this.db
        .select({ n: oauthGrants.callCount })
        .from(oauthGrants)
        .where(eq(oauthGrants.id, grantId))
        .get();
      await this.db
        .update(oauthGrants)
        .set({
          lastUsedAt: new Date(this.now()).toISOString(),
          callCount: (row?.n ?? 0) + 1,
        })
        .where(eq(oauthGrants.id, grantId));
    } catch {
      // Best-effort bookkeeping.
    }
  }

  // ─── Connected apps (admin) ──────────────────────────────

  async listGrants(userId?: string): Promise<
    Array<{
      id: string;
      clientName: string;
      userId: string;
      scopes: OAuthScope[];
      createdAt: string;
      lastUsedAt: string | null;
      callCount: number;
    }>
  > {
    const rows = await this.db
      .select({
        id: oauthGrants.id,
        clientName: oauthClients.name,
        userId: oauthGrants.userId,
        scopes: oauthGrants.scopes,
        createdAt: oauthGrants.createdAt,
        lastUsedAt: oauthGrants.lastUsedAt,
        callCount: oauthGrants.callCount,
        refreshExpiresAt: oauthGrants.refreshExpiresAt,
      })
      .from(oauthGrants)
      .innerJoin(oauthClients, eq(oauthClients.id, oauthGrants.clientId))
      .where(
        userId
          ? and(isNull(oauthGrants.revokedAt), eq(oauthGrants.userId, userId))
          : isNull(oauthGrants.revokedAt),
      )
      .orderBy(desc(oauthGrants.createdAt))
      .all();
    const nowIso = new Date(this.now()).toISOString();
    return rows
      .filter((r) => r.refreshExpiresAt >= nowIso)
      .map((r) => ({
        id: r.id,
        clientName: r.clientName,
        userId: r.userId,
        scopes: parseScopes(JSON.parse(r.scopes).join(" ")),
        createdAt: r.createdAt,
        lastUsedAt: r.lastUsedAt,
        callCount: r.callCount,
      }));
  }

  async revokeGrant(grantId: string, userId?: string): Promise<boolean> {
    const where = userId
      ? and(eq(oauthGrants.id, grantId), eq(oauthGrants.userId, userId))
      : eq(oauthGrants.id, grantId);
    const row = await this.db
      .update(oauthGrants)
      .set({ revokedAt: new Date(this.now()).toISOString() })
      .where(and(where, isNull(oauthGrants.revokedAt)))
      .returning({ id: oauthGrants.id })
      .get();
    return !!row;
  }
}
