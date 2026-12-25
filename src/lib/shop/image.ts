/**
 * Image URL helpers for shop media (`/api/media/<id>`).
 *
 * Resized variants use Cloudflare's URL transformations
 * (`/cdn-cgi/image/width=W,format=auto/<path>`). Those only work on a zone
 * or Worker with Image Transformations enabled; elsewhere the URL fails
 * rather than falling back. So resizing is opt-in per deployment with the
 * IMAGE_TRANSFORMS=true variable, and without it the original is served
 * (with width/height, sizes and priority hints still applied).
 */
export const SHOP_IMAGE_WIDTHS = [160, 320, 640, 1024] as const;

export function mediaPath(mediaId: string): string {
  return `/api/media/${encodeURIComponent(mediaId)}`;
}

export function transformedPath(path: string, width: number): string {
  return `/cdn-cgi/image/width=${width},format=auto,quality=85${path}`;
}

/** `src`/`srcset` for a media id; srcset only when transforms are enabled. */
export function shopImageSources(
  mediaId: string,
  opts: {
    transforms: boolean;
    widths?: readonly number[];
    fallbackWidth?: number;
  },
): { src: string; srcset?: string } {
  const path = mediaPath(mediaId);
  if (!opts.transforms) return { src: path };
  const widths = opts.widths ?? SHOP_IMAGE_WIDTHS;
  const fallback =
    opts.fallbackWidth ?? widths[Math.min(2, widths.length - 1)]!;
  return {
    src: transformedPath(path, fallback),
    srcset: widths.map((w) => `${transformedPath(path, w)} ${w}w`).join(", "),
  };
}
