/**
 * Where to send an admin after sign-in. Only same-site admin paths are
 * accepted, so `?next=` can never become an open redirect.
 */
export function safeAdminNext(raw: string | null | undefined): string | null {
  if (!raw) return null;
  if (!raw.startsWith("/admin/") || raw.startsWith("//") || raw.includes("\\"))
    return null;
  if ([...raw].some((c) => c.charCodeAt(0) < 0x20)) return null;
  return raw;
}
