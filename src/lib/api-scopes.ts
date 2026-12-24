/**
 * API key scopes.
 *
 * Content scopes read published content through /api/public/*. Admin
 * scopes reach /api/v1/admin/* (orders, products, stock), which carries
 * customer data and can change stock, so they are deliberately NOT
 * covered by the `*:read` wildcard: a key must be granted each admin
 * scope by name.
 */

export const CONTENT_SCOPES = [
  "*:read",
  "articles:read",
  "categories:read",
  "tags:read",
  "pages:read",
] as const;

export const ADMIN_SCOPES = [
  "orders:read",
  "orders:write",
  "fulfillments:write",
  "products:read",
  "inventory:read",
  "inventory:write",
  "customers:read",
] as const;

export type ContentScope = (typeof CONTENT_SCOPES)[number];
export type AdminScope = (typeof ADMIN_SCOPES)[number];
export type ApiKeyScope = ContentScope | AdminScope;

export const ALL_SCOPES: readonly ApiKeyScope[] = [
  ...CONTENT_SCOPES,
  ...ADMIN_SCOPES,
];

export function isAdminScope(scope: string): scope is AdminScope {
  return (ADMIN_SCOPES as readonly string[]).includes(scope);
}

export function isKnownScope(scope: string): scope is ApiKeyScope {
  return (ALL_SCOPES as readonly string[]).includes(scope);
}

/**
 * Whether a key holding `granted` may use `required`. `*:read` covers
 * the content read scopes only, never an admin scope.
 */
export function scopeAllows(
  granted: readonly string[],
  required: ApiKeyScope,
): boolean {
  if (granted.includes(required)) return true;
  if (isAdminScope(required)) return false;
  return granted.includes("*:read");
}
