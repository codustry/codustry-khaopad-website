/**
 * Browser-side help for the transfer-slip upload (PR 6). Both steps are
 * best effort: the server never trusts them, and a slip that fails here
 * still uploads and waits for staff.
 *
 *   readSlipQr   the text of the slip's QR (`<bank>:<transRef>` inside),
 *                with the browser's BarcodeDetector where it exists and a
 *                lazily loaded pure-JS decoder elsewhere (iOS Safari).
 *                The decoder is only downloaded when a slip is chosen.
 *   shrinkSlip   re-encodes the photo as a JPEG, at most 1600 px on the
 *                long edge. That strips EXIF (location, device) and keeps
 *                uploads small on mobile data.
 */

const MAX_EDGE = 1600;

type Detector = {
  detect(source: ImageBitmap): Promise<Array<{ rawValue?: string }>>;
};
type DetectorCtor = new (opts: { formats: string[] }) => Detector;

function canvasFor(bitmap: ImageBitmap, maxEdge: number) {
  const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
  const w = Math.max(1, Math.round(bitmap.width * scale));
  const h = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(bitmap, 0, 0, w, h);
  return { canvas, ctx, w, h };
}

/** The slip QR's text, or "" when none could be read. Never throws. */
export async function readSlipQr(file: Blob): Promise<string> {
  let bitmap: ImageBitmap | null = null;
  try {
    bitmap = await createImageBitmap(file);
    const Ctor = (globalThis as { BarcodeDetector?: DetectorCtor })
      .BarcodeDetector;
    if (Ctor) {
      try {
        const codes = await new Ctor({ formats: ["qr_code"] }).detect(bitmap);
        const hit = codes.find((c) => c.rawValue)?.rawValue;
        if (hit) return hit.slice(0, 512);
      } catch {
        // Unsupported format list or engine: fall through to the decoder.
      }
    }
    const { default: jsQR } = await import("jsqr");
    // Full frame first, then a sharper pass on the lower half, where
    // Thai bank apps print the slip QR.
    for (const edge of [1200, 2000]) {
      const c = canvasFor(bitmap, edge);
      if (!c) return "";
      const frames: Array<[number, number]> = [
        [0, c.h],
        [Math.floor(c.h / 2), c.h - Math.floor(c.h / 2)],
      ];
      for (const [y, h] of frames) {
        const img = c.ctx.getImageData(0, y, c.w, h);
        const code = jsQR(img.data, img.width, img.height, {
          inversionAttempts: "dontInvert",
        });
        if (code?.data) return code.data.slice(0, 512);
      }
    }
    return "";
  } catch {
    return "";
  } finally {
    bitmap?.close();
  }
}

/** A JPEG copy, at most 1600 px on the long edge; the original on failure. */
export async function shrinkSlip(file: Blob): Promise<Blob> {
  try {
    const bitmap = await createImageBitmap(file);
    const c = canvasFor(bitmap, MAX_EDGE);
    bitmap.close();
    if (!c) return file;
    const blob = await new Promise<Blob | null>((resolve) =>
      c.canvas.toBlob(resolve, "image/jpeg", 0.85),
    );
    return blob ?? file;
  } catch {
    return file;
  }
}

/** "hh:mm:ss" (or "m:ss") until `deadline`; null once it has passed. */
export function countdownText(deadline: number, now: number): string | null {
  const s = Math.floor((deadline - now) / 1000);
  if (s <= 0) return null;
  const h = Math.floor(s / 3600);
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, "0");
  const ss = String(s % 60).padStart(2, "0");
  return h > 0 ? `${h}:${mm}:${ss}` : `${Number(mm)}:${ss}`;
}
