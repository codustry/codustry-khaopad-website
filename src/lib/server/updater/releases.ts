/**
 * Engine release feed: GitHub Releases of codustry/khaopad.
 *
 * The repo is public, so no token is needed. Results are cached in KV for
 * a day, so a site asks GitHub at most once a day however often the page
 * is opened (the unauthenticated API allows 60 requests an hour per IP,
 * and Workers share IPs). A failed check is cached for an hour so an
 * outage is not retried on every page view.
 */
import { GITHUB_API, githubHeaders } from "./github-app";
import { isNewerVersion, isValidReleaseTag } from "./version";

export const ENGINE_REPO = "codustry/khaopad";
export const ENGINE_REPO_URL = `https://github.com/${ENGINE_REPO}`;

const CACHE_KEY = "updater:releases:v1";
const CACHE_TTL_SECONDS = 24 * 60 * 60;
const ERROR_TTL_SECONDS = 60 * 60;
/** Release notes longer than this are cut; the full text is on GitHub. */
const MAX_BODY_CHARS = 20_000;

export type EngineRelease = {
  tag: string;
  name: string;
  body: string;
  url: string;
  publishedAt: string | null;
};

export type ReleaseFeed = {
  releases: EngineRelease[];
  checkedAt: string;
  error: string | null;
};

type KvLike = Pick<KVNamespace, "get" | "put">;

type RawRelease = {
  tag_name?: unknown;
  name?: unknown;
  body?: unknown;
  html_url?: unknown;
  published_at?: unknown;
  draft?: unknown;
  prerelease?: unknown;
};

/** Keep only published, final releases with a valid tag. Exported for tests. */
export function normalizeReleases(raw: unknown): EngineRelease[] {
  if (!Array.isArray(raw)) return [];
  const out: EngineRelease[] = [];
  for (const r of raw as RawRelease[]) {
    if (!r || r.draft === true || r.prerelease === true) continue;
    if (!isValidReleaseTag(r.tag_name)) continue;
    const url =
      typeof r.html_url === "string" &&
      r.html_url.startsWith(`${ENGINE_REPO_URL}/`)
        ? r.html_url
        : `${ENGINE_REPO_URL}/releases/tag/${r.tag_name}`;
    out.push({
      tag: r.tag_name,
      name: typeof r.name === "string" && r.name ? r.name : r.tag_name,
      body: typeof r.body === "string" ? r.body.slice(0, MAX_BODY_CHARS) : "",
      url,
      publishedAt: typeof r.published_at === "string" ? r.published_at : null,
    });
  }
  return out;
}

async function fetchReleases(fetchFn: typeof fetch): Promise<EngineRelease[]> {
  const res = await fetchFn(
    `${GITHUB_API}/repos/${ENGINE_REPO}/releases?per_page=30`,
    {
      headers: githubHeaders(),
    },
  );
  if (!res.ok)
    throw new Error(`GitHub releases request failed (HTTP ${res.status})`);
  return normalizeReleases(await res.json());
}

/**
 * The release feed, from KV when fresh. `kv` may be absent (plain
 * `vite dev`): then every call goes to GitHub.
 */
export async function getReleaseFeed(
  kv: KvLike | undefined,
  fetchFn: typeof fetch = fetch,
): Promise<ReleaseFeed> {
  if (kv) {
    try {
      const cached = await kv.get<ReleaseFeed>(CACHE_KEY, "json");
      if (cached && Array.isArray(cached.releases)) return cached;
    } catch {
      // A broken cache entry is refetched below.
    }
  }

  let feed: ReleaseFeed;
  try {
    feed = {
      releases: await fetchReleases(fetchFn),
      checkedAt: new Date().toISOString(),
      error: null,
    };
  } catch (err) {
    feed = {
      releases: [],
      checkedAt: new Date().toISOString(),
      error: err instanceof Error ? err.message : "Release check failed",
    };
  }

  if (kv) {
    await kv
      .put(CACHE_KEY, JSON.stringify(feed), {
        expirationTtl: feed.error ? ERROR_TTL_SECONDS : CACHE_TTL_SECONDS,
      })
      .catch(() => {});
  }
  return feed;
}

/** Releases newer than `current`, newest first. */
export function newerReleases(
  feed: ReleaseFeed,
  current: string,
): EngineRelease[] {
  return feed.releases
    .filter((r) => isNewerVersion(r.tag, current))
    .sort((a, b) => (isNewerVersion(a.tag, b.tag) ? -1 : 1));
}

/**
 * Is `tag` a valid, existing, published release newer than `current`?
 * The gate every action applies before it dispatches a workflow.
 */
export function isOfferedRelease(
  feed: ReleaseFeed,
  tag: unknown,
  current: string,
): boolean {
  if (!isValidReleaseTag(tag)) return false;
  return newerReleases(feed, current).some((r) => r.tag === tag);
}
