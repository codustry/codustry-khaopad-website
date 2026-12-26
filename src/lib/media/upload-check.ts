/**
 * Client-side pre-flight for media uploads, mirroring the limits that
 * POST /api/media enforces (src/routes/api/media/+server.ts). Checking
 * first means a 30 MB file is refused before it is sent, instead of
 * after the whole body has gone up. The server stays authoritative.
 */

/** Keep in sync with MAX_UPLOAD_BYTES in /api/media (a test checks). */
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
/**
 * Coarse pre-filter. The server sniffs the bytes and checks them against
 * ALLOWED_UPLOAD_TYPES ($lib/server/media/content-type); every type in
 * that list must start with one of these prefixes (a test checks).
 */
export const ALLOWED_UPLOAD_PREFIXES = [
  "image/",
  "video/",
  "audio/",
  "application/pdf",
];

export type UploadProblem =
  { kind: "too_large"; maxBytes: number } | { kind: "type"; type: string };

export function checkUpload(file: {
  size: number;
  type: string;
}): UploadProblem | null {
  if (file.size > MAX_UPLOAD_BYTES) {
    return { kind: "too_large", maxBytes: MAX_UPLOAD_BYTES };
  }
  // An empty type (unknown extension) is left for the server to sniff.
  if (
    file.type &&
    !ALLOWED_UPLOAD_PREFIXES.some((p) => file.type.startsWith(p))
  ) {
    return { kind: "type", type: file.type };
  }
  return null;
}

/**
 * Map a failed upload response to a problem the UI can phrase, instead of
 * showing the raw JSON body.
 */
export function problemFromResponse(
  status: number,
  body: string,
): UploadProblem | { kind: "server"; status: number; message: string | null } {
  if (status === 413) return { kind: "too_large", maxBytes: MAX_UPLOAD_BYTES };
  let message: string | null = null;
  try {
    const parsed = JSON.parse(body) as { message?: unknown };
    if (typeof parsed?.message === "string") message = parsed.message;
  } catch {
    // Non-JSON body (HTML error page, proxy text): don't surface it.
  }
  if (status === 415) {
    const type = message?.match(/content type:\s*(\S+)/i)?.[1] ?? "";
    return { kind: "type", type };
  }
  return { kind: "server", status, message };
}

export function formatMegabytes(bytes: number): string {
  const mb = bytes / (1024 * 1024);
  return Number.isInteger(mb) ? `${mb} MB` : `${mb.toFixed(1)} MB`;
}
