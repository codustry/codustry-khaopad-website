/**
 * Copy source product images into the Khao Pad media library (R2), once.
 *
 * Dedupe, in order: the source image id already copied → reuse; the
 * sender's sha256 matches an image already copied → reuse without
 * fetching; the fetched bytes hash to an image already copied → reuse.
 *
 * Fetching is guarded: https only, public hosts only (the webhook SSRF
 * rules), no redirects, 15 s timeout, ≤ 10 MB, PNG/JPEG/WebP/GIF only.
 */
import { drizzle } from "drizzle-orm/d1";
import { and, eq } from "drizzle-orm";
import { validateWebhookUrl } from "$lib/server/webhooks/url";
import type { MediaRecord, MediaUploadInput } from "$lib/server/media/types";
import type { ProductSyncImage } from "./contract";
import { connectorMedia } from "./schema";

export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const TYPES: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
};

export type MediaUploader = {
  upload(input: MediaUploadInput): Promise<MediaRecord>;
};

export type ImageCopyResult =
  { ok: true; mediaId: string; reused: boolean } | { ok: false; error: string };

async function sha256Hex(data: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

export async function copySourceImage(
  d1: D1Database,
  connectorId: string,
  img: ProductSyncImage,
  media: MediaUploader,
  opts: { fetchImpl?: typeof fetch; allowHttp?: boolean } = {},
): Promise<ImageCopyResult> {
  const db = drizzle(d1);
  const now = new Date().toISOString();
  const byId = await db
    .select({ mediaId: connectorMedia.mediaId })
    .from(connectorMedia)
    .where(
      and(
        eq(connectorMedia.connectorId, connectorId),
        eq(connectorMedia.externalId, img.id),
      ),
    )
    .get();
  if (byId) return { ok: true, mediaId: byId.mediaId, reused: true };

  const remember = async (mediaId: string, sha: string | null) => {
    await db
      .insert(connectorMedia)
      .values({
        connectorId,
        externalId: img.id,
        sha256: sha,
        mediaId,
        createdAt: now,
      })
      .onConflictDoNothing()
      .run();
  };
  const bySha = async (sha: string) =>
    db
      .select({ mediaId: connectorMedia.mediaId })
      .from(connectorMedia)
      .where(
        and(
          eq(connectorMedia.connectorId, connectorId),
          eq(connectorMedia.sha256, sha),
        ),
      )
      .get();

  if (img.sha256) {
    const hit = await bySha(img.sha256);
    if (hit) {
      await remember(hit.mediaId, img.sha256);
      return { ok: true, mediaId: hit.mediaId, reused: true };
    }
  }

  const check = validateWebhookUrl(img.url, { allowHttp: opts.allowHttp });
  if (!check.ok) return { ok: false, error: `url: ${check.error}` };

  let res: Response;
  try {
    res = await (opts.fetchImpl ?? fetch)(img.url, {
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
  } catch (err) {
    return { ok: false, error: `fetch failed: ${(err as Error).message}` };
  }
  if (!res.ok) return { ok: false, error: `fetch returned ${res.status}` };
  const type = (res.headers.get("content-type") ?? "")
    .split(";")[0]
    .trim()
    .toLowerCase();
  const ext = TYPES[type];
  if (!ext) return { ok: false, error: `unsupported type ${type || "none"}` };
  const declared = Number(res.headers.get("content-length") ?? "0");
  if (declared > MAX_IMAGE_BYTES) return { ok: false, error: "too large" };
  const data = await res.arrayBuffer();
  if (data.byteLength > MAX_IMAGE_BYTES) {
    return { ok: false, error: "too large" };
  }
  const sha = await sha256Hex(data);
  const hit = await bySha(sha);
  if (hit) {
    await remember(hit.mediaId, sha);
    return { ok: true, mediaId: hit.mediaId, reused: true };
  }
  const safeId = img.id.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 60) || "image";
  const record = await media.upload({
    filename: `tonbab-${safeId}.${ext}`,
    mimeType: type,
    data,
    altText: img.alt ?? undefined,
  });
  await remember(record.id, sha);
  return { ok: true, mediaId: record.id, reused: false };
}
