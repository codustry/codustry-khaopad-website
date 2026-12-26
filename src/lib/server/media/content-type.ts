/**
 * Media upload and serving rules.
 *
 * Uploads used to be accepted on any `image/*`, `video/*` or `audio/*`
 * type the client claimed, and served back with that stored type from
 * the site origin — which is also the admin origin. An `image/svg+xml`
 * (or an HTML file labelled `image/png`) opened directly at
 * `/api/media/<id>` could then run script there.
 *
 * Now the type is decided by the file's leading bytes, never by the
 * client, and only the exact raster / video / audio / PDF types below
 * are accepted. SVG is refused for new uploads. Every media response
 * also carries a sandboxing CSP and `nosniff`, and any type that is not
 * safe to show inline is sent as an attachment.
 */

/** The only types an upload may have, decided by {@link sniffMediaType}. */
export const ALLOWED_UPLOAD_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/avif",
  "image/gif",
  "video/mp4",
  "video/webm",
  "video/quicktime",
  "audio/mpeg",
  "audio/ogg",
  "audio/wav",
  "audio/flac",
  "audio/mp4",
  "application/pdf",
] as const;

export type AllowedUploadType = (typeof ALLOWED_UPLOAD_TYPES)[number];

/** Bytes {@link sniffMediaType} needs to see. */
export const SNIFF_BYTES = 64;

function ascii(bytes: Uint8Array, start: number, length: number): string {
  let out = "";
  for (let i = start; i < start + length && i < bytes.length; i++) {
    out += String.fromCharCode(bytes[i]);
  }
  return out;
}

function startsWith(bytes: Uint8Array, sig: readonly number[]): boolean {
  if (bytes.length < sig.length) return false;
  return sig.every((b, i) => bytes[i] === b);
}

const AVIF_BRANDS = new Set(["avif", "avis"]);
/** HEIF still-image brands: not AVIF, not MP4, so refused. */
const HEIF_BRANDS = new Set([
  "heic",
  "heix",
  "hevc",
  "hevx",
  "heim",
  "heis",
  "mif1",
  "msf1",
]);
/** ISO-BMFF brands browsers play as `video/mp4`. */
const MP4_BRANDS = new Set([
  "isom",
  "iso2",
  "iso3",
  "iso4",
  "iso5",
  "iso6",
  "mp41",
  "mp42",
  "avc1",
  "dash",
  "M4V ",
  "M4VP",
  "MSNV",
  "NDAS",
  "f4v ",
  "mmp4",
]);

function sniffIsoBmff(bytes: Uint8Array): AllowedUploadType | null {
  if (ascii(bytes, 4, 4) !== "ftyp") return null;
  const boxSize =
    ((bytes[0] << 24) | (bytes[1] << 16) | (bytes[2] << 8) | bytes[3]) >>> 0;
  const major = ascii(bytes, 8, 4);
  const brands = [major];
  const end = Math.min(boxSize, bytes.length);
  for (let i = 16; i + 4 <= end; i += 4) brands.push(ascii(bytes, i, 4));
  if (brands.some((b) => AVIF_BRANDS.has(b))) return "image/avif";
  if (HEIF_BRANDS.has(major)) return null;
  if (major === "M4A " || major === "M4B ") return "audio/mp4";
  if (major === "qt  ") return "video/quicktime";
  if (brands.some((b) => MP4_BRANDS.has(b))) return "video/mp4";
  return null;
}

/**
 * The upload type of a file, read from its first bytes
 * ({@link SNIFF_BYTES} is enough). Null means "not an allowed type",
 * whatever the client said: SVG, HTML, scripts, HEIC and unknown data
 * all return null.
 */
export function sniffMediaType(
  input: ArrayBuffer | Uint8Array,
): AllowedUploadType | null {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return "image/png";
  }
  const head6 = ascii(bytes, 0, 6);
  if (head6 === "GIF87a" || head6 === "GIF89a") return "image/gif";
  if (ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 4) === "WEBP") {
    return "image/webp";
  }
  if (ascii(bytes, 0, 5) === "%PDF-") return "application/pdf";
  if (ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 4) === "WAVE") {
    return "audio/wav";
  }
  if (ascii(bytes, 0, 4) === "OggS") return "audio/ogg";
  if (ascii(bytes, 0, 4) === "fLaC") return "audio/flac";
  // MP3: an ID3v2 tag, or a bare MPEG audio frame sync (11 set bits,
  // layer bits not 00).
  if (ascii(bytes, 0, 3) === "ID3") return "audio/mpeg";
  if (
    bytes.length >= 2 &&
    bytes[0] === 0xff &&
    (bytes[1] & 0xe0) === 0xe0 &&
    (bytes[1] & 0x06) !== 0
  ) {
    return "audio/mpeg";
  }
  if (startsWith(bytes, [0x1a, 0x45, 0xdf, 0xa3])) {
    // EBML: Matroska or WebM. Only WebM (DocType "webm") is accepted.
    return ascii(bytes, 0, SNIFF_BYTES).includes("webm") ? "video/webm" : null;
  }
  return sniffIsoBmff(bytes);
}

/** File extension for each allowed type, so stored names match content. */
export const EXTENSION_FOR_TYPE: Record<AllowedUploadType, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/avif": "avif",
  "image/gif": "gif",
  "video/mp4": "mp4",
  "video/webm": "webm",
  "video/quicktime": "mov",
  "audio/mpeg": "mp3",
  "audio/ogg": "ogg",
  "audio/wav": "wav",
  "audio/flac": "flac",
  "audio/mp4": "m4a",
  "application/pdf": "pdf",
};

/**
 * Types sent inline from `/api/media/*`. Everything else (PDF, anything
 * unexpected stored before upload sniffing existed) is sent with
 * `Content-Disposition: attachment`. SVG already in the library stays
 * inline so existing `<img>` references keep rendering; the sandboxing
 * CSP below stops an SVG opened directly from running script.
 */
const INLINE_TYPES = new Set<string>([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/avif",
  "image/gif",
  "video/mp4",
  "video/webm",
  "video/quicktime",
  "audio/mpeg",
  "audio/ogg",
  "audio/wav",
  "audio/flac",
  "audio/mp4",
  "image/svg+xml",
]);

/**
 * CSP for media responses. `sandbox` gives a document opened from this
 * URL an opaque origin with scripts disabled; `default-src 'none'` stops
 * it loading anything. Neither affects an `<img>`/`<video>` that embeds
 * the file, as CSP on a subresource only governs the resource when it is
 * rendered as a document.
 */
export const MEDIA_CSP =
  "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox";

function normaliseType(mimeType: string): string {
  return mimeType.split(";")[0].trim().toLowerCase();
}

export function isInlineMediaType(mimeType: string): boolean {
  return INLINE_TYPES.has(normaliseType(mimeType));
}

/**
 * Security headers for a media response, for the type actually sent.
 */
export function mediaSecurityHeaders(
  mimeType: string,
  filename?: string,
): Record<string, string> {
  const headers: Record<string, string> = {
    "Content-Security-Policy": MEDIA_CSP,
    "X-Content-Type-Options": "nosniff",
  };
  if (!isInlineMediaType(mimeType)) {
    const safeName = (filename ?? "")
      .replace(/[^\w.\-+]/g, "_")
      .replace(/^\.+/, "");
    // Non-ASCII names (Thai) also get the RFC 6266 `filename*` form, so
    // the download keeps its real name; `filename` stays as the fallback.
    const name = filename ?? "";
    const unicode =
      name && /[\u0080-\uffff]/.test(name)
        ? `; filename*=UTF-8''${encodeURIComponent(name)}`
        : "";
    headers["Content-Disposition"] = safeName
      ? `attachment; filename="${safeName}"${unicode}`
      : "attachment";
  }
  return headers;
}
