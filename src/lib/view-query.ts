/**
 * Canonical form of an index list's query string, shared by the saved
 * views service (server) and IndexTable (client): no `page`, no empty
 * values, keys sorted. Two URLs that show the same rows normalise to
 * the same string, which is how a saved view tab knows it is current.
 */
export function normaliseViewQuery(raw: string | URLSearchParams): string {
  const params =
    typeof raw === "string" ? new URLSearchParams(raw.replace(/^\?/, "")) : raw;
  const entries = [...params.entries()]
    .filter(([k, v]) => k !== "page" && v.trim() !== "")
    .sort(([a, av], [b, bv]) =>
      a < b ? -1 : a > b ? 1 : av < bv ? -1 : av > bv ? 1 : 0,
    );
  return new URLSearchParams(entries).toString();
}
