import { describe, expect, it } from "vitest";
import { POST } from "./+server";
import { GET as getMedia } from "./[id]/+server";
import { MEDIA_CSP } from "$lib/server/media/content-type";

/**
 * Upload validation and media response headers: the stored type is
 * sniffed from the bytes, SVG/HTML are refused, and every media response
 * carries a sandboxing CSP.
 */

type PostEvent = Parameters<typeof POST>[0];
type GetEvent = Parameters<typeof getMedia>[0];

const PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13,
]);

function uploadEvent(file: File) {
  const uploads: { mimeType: string; filename: string }[] = [];
  const form = new FormData();
  form.set("file", file);
  const request = new Request("https://www.example.com/api/media", {
    method: "POST",
    body: form,
  });
  const event = {
    request,
    locals: {
      user: { id: "u1", role: "author" },
      media: {
        upload: async (input: { mimeType: string; filename: string }) => {
          uploads.push(input);
          return { id: "m1", mimeType: input.mimeType };
        },
      },
    },
  } as unknown as PostEvent;
  return { event, uploads };
}

async function status(
  run: () => Response | Promise<Response>,
): Promise<number> {
  try {
    return (await run()).status;
  } catch (err) {
    return (err as { status: number }).status;
  }
}

describe("POST /api/media upload type", () => {
  it("refuses an SVG even when it claims image/svg+xml", async () => {
    const svg = new File(
      ['<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>'],
      "logo.svg",
      { type: "image/svg+xml" },
    );
    const { event, uploads } = uploadEvent(svg);
    expect(await status(() => POST(event))).toBe(415);
    expect(uploads).toHaveLength(0);
  });

  it("refuses HTML that claims to be image/png", async () => {
    const html = new File(["<html><script>alert(1)</script>"], "x.png", {
      type: "image/png",
    });
    const { event, uploads } = uploadEvent(html);
    expect(await status(() => POST(event))).toBe(415);
    expect(uploads).toHaveLength(0);
  });

  it("stores the sniffed type and a matching extension, not the client's", async () => {
    const png = new File([PNG], "photo.svg", { type: "image/svg+xml" });
    const { event, uploads } = uploadEvent(png);
    expect(await status(() => POST(event))).toBe(201);
    expect(uploads[0].mimeType).toBe("image/png");
    expect(uploads[0].filename).toBe("photo.png");
  });
});

function getEvent(mimeType: string, r2Key = "media/m1/f") {
  const headers: Record<string, string> = {};
  const event = {
    params: { id: "m1" },
    locals: {
      media: {
        get: async () => ({
          id: "m1",
          r2Key,
          mimeType,
          size: 3,
          filename: "file.bin",
        }),
        getCdnUrl: () => null,
        getFile: async () => new Uint8Array([1, 2, 3]),
      },
    },
    setHeaders: (h: Record<string, string>) => Object.assign(headers, h),
  } as unknown as GetEvent;
  return { event, headers };
}

describe("GET /api/media/[id] headers", () => {
  for (const [name, handler] of [["[id]", getMedia]] as const) {
    it(`${name}: legacy SVG stays inline but sandboxed`, async () => {
      const { event, headers } = getEvent("image/svg+xml");
      await handler(event as never);
      expect(headers["Content-Type"]).toBe("image/svg+xml");
      expect(headers["Content-Security-Policy"]).toBe(MEDIA_CSP);
      expect(headers["Content-Disposition"]).toBeUndefined();
    });

    it(`${name}: PDF and unknown types download`, async () => {
      for (const t of ["application/pdf", "text/html"]) {
        const { event, headers } = getEvent(t);
        await handler(event as never);
        expect(headers["Content-Security-Policy"]).toBe(MEDIA_CSP);
        expect(headers["Content-Disposition"]).toMatch(/^attachment/);
      }
    });

    it(`${name}: rasters are inline with the CSP`, async () => {
      const { event, headers } = getEvent("image/webp");
      await handler(event as never);
      expect(headers["Content-Security-Policy"]).toBe(MEDIA_CSP);
      expect(headers["Content-Disposition"]).toBeUndefined();
    });
  }
});
