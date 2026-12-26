/**
 * API key scopes.
 *
 * Three groups:
 * - content read scopes read published content through /api/public/*;
 *   the `*:read` wildcard covers exactly these;
 * - content write scopes edit articles and pages (used by the MCP
 *   server);
 * - admin scopes reach /api/v1/admin/* (orders, products, stock), which
 *   carries customer data and can change stock.
 *
 * Only the content read scopes are covered by `*:read`. Every write
 * scope and every admin scope must be granted by name.
 *
 * Scope names are part of the public contract (API keys, connectors,
 * the MCP server). Add new ones; never rename or remove one.
 */

export const CONTENT_SCOPES = [
  "*:read",
  "articles:read",
  "categories:read",
  "tags:read",
  "pages:read",
] as const;

export const CONTENT_WRITE_SCOPES = ["articles:write", "pages:write"] as const;

export const ADMIN_SCOPES = [
  "orders:read",
  "orders:write",
  "fulfillments:write",
  // PR 7: record a payment collected outside Khao Pad (cash on
  // delivery). Moves an order to paid, so it is never part of a default
  // grant (connectors ask for it by name).
  "payments:write",
  "products:read",
  "products:write",
  "inventory:read",
  "inventory:write",
  "customers:read",
  // Promotions v2 (contracts/connectors/promotions.md): read promotions,
  // codes, usage and the redemption feed; create and update promotions,
  // add and disable codes. Changes what customers pay, so never part of
  // a default grant: a key gets them by name (the Tonbab pairing asks
  // for both, because pushing promotions and codes is its job).
  "discounts:read",
  "discounts:write",
] as const;

export type ContentScope = (typeof CONTENT_SCOPES)[number];
export type ContentWriteScope = (typeof CONTENT_WRITE_SCOPES)[number];
export type AdminScope = (typeof ADMIN_SCOPES)[number];
export type ApiKeyScope = ContentScope | ContentWriteScope | AdminScope;
/** Any scope that must be granted by name (never via `*:read`). */
export type ExplicitScope = ContentWriteScope | AdminScope;

export const ALL_SCOPES: readonly ApiKeyScope[] = [
  ...CONTENT_SCOPES,
  ...CONTENT_WRITE_SCOPES,
  ...ADMIN_SCOPES,
];

export function isAdminScope(scope: string): scope is AdminScope {
  return (ADMIN_SCOPES as readonly string[]).includes(scope);
}

export function isContentWriteScope(scope: string): scope is ContentWriteScope {
  return (CONTENT_WRITE_SCOPES as readonly string[]).includes(scope);
}

export function isKnownScope(scope: string): scope is ApiKeyScope {
  return (ALL_SCOPES as readonly string[]).includes(scope);
}

/**
 * Whether a key holding `granted` may use `required`. `*:read` covers
 * the content read scopes only: never a write scope, never an admin
 * scope.
 */
export function scopeAllows(
  granted: readonly string[],
  required: ApiKeyScope,
): boolean {
  if (granted.includes(required)) return true;
  if (required === "*:read") return false;
  if ((CONTENT_SCOPES as readonly string[]).includes(required)) {
    return granted.includes("*:read");
  }
  return false;
}
