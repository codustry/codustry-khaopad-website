import { describe, expect, it } from "vitest";
import {
  MEDIA_CSP,
  isInlineMediaType,
  mediaSecurityHeaders,
  sniffMediaType,
} from "./content-type";

const enc = (s: string) => new TextEncoder().encode(s);
function bytes(...parts: (number[] | string)[]): Uint8Array {
  const out: number[] = [];
  for (const p of parts) out.push(...(typeof p === "string" ? enc(p) : p));
  return new Uint8Array(out);
}
/** ISO-BMFF `ftyp` box with the given major + compatible brands. */
function ftyp(major: string, ...compat: string[]): Uint8Array {
  const size = 16 + compat.length * 4;
  return bytes([0, 0, 0, size], "ftyp", major, [0, 0, 0, 0], compat.join(""));
}

describe("sniffMediaType", () => {
  it("recognises each allowed type by its magic bytes", () => {
    expect(sniffMediaType(bytes([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]))).toBe(
      "image/jpeg",
    );
    expect(
      sniffMediaType(bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
    ).toBe("image/png");
    expect(sniffMediaType(bytes("GIF89a", [1, 0]))).toBe("image/gif");
    expect(sniffMediaType(bytes("GIF87a"))).toBe("image/gif");
    expect(sniffMediaType(bytes("RIFF", [0, 0, 0, 0], "WEBPVP8 "))).toBe(
      "image/webp",
    );
    expect(sniffMediaType(ftyp("avif", "mif1", "miaf"))).toBe("image/avif");
    expect(sniffMediaType(ftyp("mif1", "avif"))).toBe("image/avif");
    expect(sniffMediaType(ftyp("isom", "iso2", "mp41"))).toBe("video/mp4");
    expect(
      sniffMediaType(bytes([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x82], "webm")),
    ).toBe("video/webm");
    expect(sniffMediaType(bytes("%PDF-1.7\n"))).toBe("application/pdf");
  });

  it("accepts an ArrayBuffer", () => {
    expect(sniffMediaType(bytes("%PDF-1.4").buffer as ArrayBuffer)).toBe(
      "application/pdf",
    );
  });

  it("rejects SVG, HTML and other script-capable content", () => {
    for (const s of [
      '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
      '<?xml version="1.0"?><svg/>',
      "<!doctype html><script>alert(1)</script>",
      "<html><body>x</body></html>",
      "alert(document.cookie)",
      "",
    ]) {
      expect(sniffMediaType(enc(s))).toBeNull();
    }
  });

  it("recognises audio and QuickTime", () => {
    expect(sniffMediaType(bytes("ID3", [4, 0, 0]))).toBe("audio/mpeg");
    expect(sniffMediaType(bytes([0xff, 0xfb, 0x90, 0x00]))).toBe("audio/mpeg");
    expect(sniffMediaType(bytes("OggS", [0]))).toBe("audio/ogg");
    expect(sniffMediaType(bytes("fLaC", [0]))).toBe("audio/flac");
    expect(sniffMediaType(bytes("RIFF", [0, 0, 0, 0], "WAVEfmt "))).toBe(
      "audio/wav",
    );
    expect(sniffMediaType(ftyp("M4A ", "M4A ", "isom"))).toBe("audio/mp4");
    expect(sniffMediaType(ftyp("qt  ", "qt  "))).toBe("video/quicktime");
  });

  it("rejects HEIC, Matroska and AAC/ADTS", () => {
    expect(sniffMediaType(ftyp("heic", "mif1", "heic"))).toBeNull();
    expect(sniffMediaType(ftyp("mif1", "heic"))).toBeNull();
    expect(
      sniffMediaType(
        bytes([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x82], "matroska"),
      ),
    ).toBeNull();
    expect(sniffMediaType(bytes([0xff, 0xf1, 0x50, 0x80]))).toBeNull();
  });

  it("does not trust a PNG signature that is cut short", () => {
    expect(sniffMediaType(bytes([0x89, 0x50, 0x4e, 0x47]))).toBeNull();
  });
});

describe("mediaSecurityHeaders", () => {
  it("sets the sandboxing CSP on every type", () => {
    for (const t of [
      "image/png",
      "image/svg+xml",
      "application/pdf",
      "text/html",
    ]) {
      const h = mediaSecurityHeaders(t);
      expect(h["Content-Security-Policy"]).toBe(MEDIA_CSP);
      expect(h["X-Content-Type-Options"]).toBe("nosniff");
    }
    expect(MEDIA_CSP).toContain("default-src 'none'");
    expect(MEDIA_CSP).toMatch(/(^|; )sandbox$/);
  });

  it("keeps rasters, video, audio and legacy SVG inline", () => {
    for (const t of [
      "image/jpeg",
      "image/png",
      "image/webp",
      "image/avif",
      "image/gif",
      "video/mp4",
      "video/webm",
      "audio/mpeg",
      "image/svg+xml",
      "IMAGE/PNG; charset=binary",
    ]) {
      expect(isInlineMediaType(t)).toBe(true);
      expect(mediaSecurityHeaders(t)["Content-Disposition"]).toBeUndefined();
    }
  });

  it("forces a download for PDF, HTML and unknown types", () => {
    for (const t of [
      "application/pdf",
      "text/html",
      "audio/x-unknown",
      "application/octet-stream",
      "",
    ]) {
      expect(mediaSecurityHeaders(t)["Content-Disposition"]).toMatch(
        /^attachment/,
      );
    }
  });

  it("puts a safe filename in Content-Disposition", () => {
    expect(
      mediaSecurityHeaders("application/pdf", 'a"b\r\nc.pdf')[
        "Content-Disposition"
      ],
    ).toBe('attachment; filename="a_b__c.pdf"');
  });

  it("adds filename* for a Thai name", () => {
    expect(
      mediaSecurityHeaders("application/pdf", "ใบเสนอราคา.pdf")[
        "Content-Disposition"
      ],
    ).toBe(
      `attachment; filename="__________.pdf"; filename*=UTF-8''${encodeURIComponent("ใบเสนอราคา.pdf")}`,
    );
  });
});
