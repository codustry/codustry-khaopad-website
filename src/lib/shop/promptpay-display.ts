/**
 * Display helpers for the direct-PromptPay payment box (v5.1 SF-13).
 * A shopper on a phone cannot scan a QR shown on that same phone, so the
 * order page also offers the PromptPay ID and amount to copy, and the QR
 * as an image to save and open in a bank app.
 */

/** Digits only: what a bank app accepts when pasted. */
export function promptpayIdDigits(id: string): string {
  return id.replace(/\D/g, "");
}

/**
 * Group a PromptPay ID the way Thai banks print it: a mobile number as
 * 081-234-5678, a national or tax ID as 1-2345-67890-12-3. Anything else
 * (an e-wallet ID) is returned as digits.
 */
export function formatPromptpayId(id: string): string {
  const d = promptpayIdDigits(id);
  if (d.length === 10) return `${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6)}`;
  if (d.length === 13) {
    return `${d.slice(0, 1)}-${d.slice(1, 5)}-${d.slice(5, 10)}-${d.slice(10, 12)}-${d.slice(12)}`;
  }
  return d;
}

/** The amount as a bank app wants it: "810.00", no currency or commas. */
export function transferAmount(amountSatang: number): string {
  return (Math.round(amountSatang) / 100).toFixed(2);
}

/**
 * Render an (SVG) QR data URL to a PNG blob with a white margin, so the
 * saved image opens in a phone's photo picker and bank apps can read it.
 * Browser only.
 */
export async function qrToPngBlob(src: string, size = 720): Promise<Blob> {
  const img = new Image();
  img.decoding = "async";
  img.src = src;
  await img.decode();
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("canvas unavailable");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, size, size);
  const pad = Math.round(size * 0.06);
  ctx.drawImage(img, pad, pad, size - pad * 2, size - pad * 2);
  return await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error("toBlob failed"))),
      "image/png",
    ),
  );
}
