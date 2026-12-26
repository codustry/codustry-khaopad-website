import { describe, expect, it } from "vitest";
import {
  MAX_BEACON_BYTES,
  MAX_PROPERTY_STRING,
  cleanProperties,
  parseBeacon,
  readCappedText,
} from "./beacon";

const URL_ = "https://site.example/api/analytics/track";
const req = (body: BodyInit, headers: Record<string, string> = {}) =>
  new Request(URL_, {
    method: "POST",
    body,
    headers,
    ...(typeof body === "string" ? {} : { duplex: "half" }),
  } as RequestInit);

describe("readCappedText", () => {
  it("refuses a declared length over the cap without reading", async () => {
    expect(
      await readCappedText(
        req("x", { "content-length": String(MAX_BEACON_BYTES + 1) }),
      ),
    ).toBeNull();
  });

  it("stops reading a body that grows past the cap", async () => {
    const chunk = new Uint8Array(1024).fill(120);
    let sent = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(c) {
        if (sent >= 100) return c.close();
        sent++;
        c.enqueue(chunk);
      },
    });
    expect(await readCappedText(req(stream))).toBeNull();
    expect(sent).toBeLessThan(10);
  });

  it("reads a body at the cap", async () => {
    const text = "a".repeat(MAX_BEACON_BYTES);
    expect(await readCappedText(req(text))).toBe(text);
  });
});

describe("cleanProperties", () => {
  it("keeps only the event's catalog keys, scalar values, truncated", () => {
    expect(
      cleanProperties("article_read", {
        articleId: "a1",
        readTimeMs: 1200,
        scrollPct: 80,
        evil: "x".repeat(10_000),
      }),
    ).toEqual({ articleId: "a1", readTimeMs: 1200, scrollPct: 80 });
    expect(
      cleanProperties("cta_click", {
        ctaId: "x".repeat(5000),
        ctaLabel: { nested: true },
        destination: ["a"],
      }),
    ).toEqual({ ctaId: "x".repeat(MAX_PROPERTY_STRING) });
    expect(
      cleanProperties("search", { query: "q", resultsCount: Infinity }),
    ).toEqual({ query: "q" });
  });
});

describe("parseBeacon", () => {
  it("accepts a browser event", async () => {
    expect(
      await parseBeacon(
        req(
          JSON.stringify({
            name: "product_view",
            properties: { productId: "p", x: 1 },
          }),
        ),
      ),
    ).toEqual({
      ok: true,
      name: "product_view",
      properties: { productId: "p" },
    });
  });

  it("refuses bad JSON, a missing name and server-only events", async () => {
    expect(await parseBeacon(req("{"))).toMatchObject({ code: "INVALID_JSON" });
    expect(await parseBeacon(req("{}"))).toMatchObject({
      code: "MISSING_NAME",
    });
    for (const name of ["purchase", "refund", "toString", "constructor"]) {
      expect(await parseBeacon(req(JSON.stringify({ name })))).toMatchObject({
        status: 400,
        code: "UNKNOWN_EVENT",
      });
    }
  });
});
