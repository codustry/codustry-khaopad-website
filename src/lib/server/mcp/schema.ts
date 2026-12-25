/**
 * OAuth 2.1 state for the MCP endpoint (/mcp).
 *
 * Kept out of content/schema.ts on purpose, like sync/schema.ts: these
 * tables belong to one feature and are created by a hand-written
 * migration (drizzle/0047_mcp_oauth.sql).
 *
 * No token, code or client secret is ever stored in clear — only its
 * SHA-256 hex. A leaked database row cannot be replayed.
 */
import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const oauthClients = sqliteTable("oauth_clients", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  /** JSON array of exact redirect URIs. */
  redirectUris: text("redirect_uris").notNull(),
  /** "none" (public client, PKCE only) or "client_secret_post". */
  tokenEndpointAuthMethod: text("token_endpoint_auth_method").notNull(),
  secretHash: text("secret_hash"),
  createdAt: text("created_at").notNull(),
});

export const oauthCodes = sqliteTable(
  "oauth_codes",
  {
    codeHash: text("code_hash").primaryKey(),
    clientId: text("client_id").notNull(),
    userId: text("user_id").notNull(),
    redirectUri: text("redirect_uri").notNull(),
    /** JSON array of granted scopes. */
    scopes: text("scopes").notNull(),
    codeChallenge: text("code_challenge").notNull(),
    resource: text("resource").notNull(),
    expiresAt: text("expires_at").notNull(),
    usedAt: text("used_at"),
  },
  (t) => [index("oauth_codes_expires_idx").on(t.expiresAt)],
);

export const oauthGrants = sqliteTable(
  "oauth_grants",
  {
    id: text("id").primaryKey(),
    clientId: text("client_id").notNull(),
    userId: text("user_id").notNull(),
    scopes: text("scopes").notNull(),
    resource: text("resource").notNull(),
    accessHash: text("access_hash").notNull().unique(),
    accessExpiresAt: text("access_expires_at").notNull(),
    refreshHash: text("refresh_hash").notNull().unique(),
    refreshExpiresAt: text("refresh_expires_at").notNull(),
    /** The refresh token this grant's current one replaced. Presenting
     *  it again is refresh-token reuse: the grant is revoked. */
    previousRefreshHash: text("previous_refresh_hash"),
    revokedAt: text("revoked_at"),
    createdAt: text("created_at").notNull(),
    lastUsedAt: text("last_used_at"),
    /** Number of tool calls, for the connected-apps list. */
    callCount: integer("call_count").notNull().default(0),
  },
  (t) => [
    index("oauth_grants_user_idx").on(t.userId),
    index("oauth_grants_prev_refresh_idx").on(t.previousRefreshHash),
  ],
);

export type OAuthClient = typeof oauthClients.$inferSelect;
export type OAuthGrant = typeof oauthGrants.$inferSelect;
