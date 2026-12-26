/**
 * Sources for ResponsiveImage (v5.1 SF-09).
 *
 * `/cdn-cgi/image/...` URLs only work on a zone with Cloudflare Image
 * Transformations enabled; everywhere else they 404 and the article
 * cover shows a broken image. Like the shop images ($lib/shop/image),
 * resized URLs are emitted only when the deployment opted in with
 * IMAGE_TRANSFORMS=true; otherwise the original is served as is.
 */
export const RESPONSIVE_WIDTHS = [640, 1024, 1920] as const;

/** Build a `/cdn-cgi/image/width=W,format=auto/<src>` URL. */
export function transformedUrl(source: string, width: number): string {
  // Only rewrite same-origin sources. Absolute URLs (e.g. an
  // already-CDN-hosted asset) get passed through verbatim.
  if (source.startsWith("http://") || source.startsWith("https://")) {
    return source;
  }
  const normalized = source.startsWith("/") ? source : `/${source}`;
  return `/cdn-cgi/image/width=${width},format=auto,quality=85${normalized}`;
}

export function responsiveSources(
  src: string,
  transforms: boolean,
): { src: string; srcset: string | undefined } {
  if (!transforms) return { src, srcset: undefined };
  return {
    // Largest width as the fallback `src` so older browsers still get
    // something reasonable.
    src: transformedUrl(src, 1920),
    srcset: RESPONSIVE_WIDTHS.map(
      (w) => `${transformedUrl(src, w)} ${w}w`,
    ).join(", "),
  };
}
