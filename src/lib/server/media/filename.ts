/**
 * Upload file names.
 *
 * The name shown in the media library keeps letters and digits in any
 * script, so "ผ้าคราม-01.jpg" stays readable. The old rule replaced
 * everything outside ASCII `\w` with "_", which turned every Thai name
 * into a row of underscores that all looked the same.
 *
 * The R2 object key is a separate, ASCII-only name: keys end up in CDN
 * URLs and logs, and the record id in the key already makes it unique.
 */

const MAX_NAME = 180;

/** Library display name: Unicode letters, marks and digits kept; path and control characters replaced. */
export function displayFilename(name: string): string {
  const cleaned = name
    .normalize("NFC")
    .replace(/[\\/]/g, "_")
    .replace(/[^\p{L}\p{M}\p{N}._\-+ ]/gu, "_")
    .replace(/^\.+/, "")
    .trim();
  if (!cleaned) return "upload.bin";
  if (cleaned.length <= MAX_NAME) return cleaned;
  const ext = /\.[^.]{1,10}$/.exec(cleaned)?.[0] ?? "";
  return cleaned.slice(0, MAX_NAME - ext.length) + ext;
}

/** ASCII-only variant for object keys and legacy headers. */
export function asciiFilename(name: string): string {
  const ext = /\.[A-Za-z0-9]{1,10}$/.exec(name)?.[0] ?? "";
  const stem = name
    .slice(0, name.length - ext.length)
    .replace(/[^\w.\-+]/g, "_")
    .replace(/^\.+/, "")
    .replace(/_+/g, "_")
    .replace(/^_+|_+$/g, "");
  return `${stem || "file"}${ext.toLowerCase()}`;
}
