import { describe, expect, it } from "vitest";
import { parseDateRange, parseOrderListQuery } from "./admin-orders";

// 2026-12-25 10:00 in Bangkok (UTC+7) = 03:00Z.
const NOW = new Date("2026-12-25T03:00:00Z");

describe("parseDateRange", () => {
  it("anchors presets to Bangkok midnight", () => {
    expect(parseDateRange("today", NOW)).toEqual({
      from: "2026-12-24T17:00:00.000Z",
      to: "2026-12-25T17:00:00.000Z",
    });
    expect(parseDateRange("7d", NOW)?.from).toBe("2026-12-18T17:00:00.000Z");
    expect(parseDateRange("30d", NOW)?.from).toBe("2026-11-25T17:00:00.000Z");
    expect(parseDateRange("month", NOW)).toEqual({
      from: "2026-11-30T17:00:00.000Z",
      to: "2026-12-31T17:00:00.000Z",
    });
  });

  it("treats a late-evening UTC instant as the next local day", () => {
    // 2026-12-24 18:00Z is already 01:00 on the 25th in Bangkok.
    expect(
      parseDateRange("today", new Date("2026-12-24T18:00:00Z"))?.from,
    ).toBe("2026-12-24T17:00:00.000Z");
  });

  it("parses inclusive custom ranges, open on either end", () => {
    expect(parseDateRange("2026-12-01..2026-12-20")).toEqual({
      from: "2026-11-30T17:00:00.000Z",
      to: "2026-12-20T17:00:00.000Z",
    });
    expect(parseDateRange("2026-12-01..")?.from).toBe(
      "2026-11-30T17:00:00.000Z",
    );
    expect(parseDateRange("..2026-12-20")?.to).toBe("2026-12-20T17:00:00.000Z");
  });

  it("rejects junk and inverted ranges", () => {
    for (const raw of [
      "",
      "..",
      "yesterday",
      "2026-13-01..",
      "2026-12-20..2026-12-01",
      "1;DROP",
    ]) {
      expect(parseDateRange(raw)).toBeNull();
    }
  });
});

describe("parseOrderListQuery", () => {
  it("keeps only whitelisted values", () => {
    const q = parseOrderListQuery(
      new URLSearchParams(
        "view=unpaid&payment=paid&fulfillment=bogus&status=x&q=%20yui%20",
      ),
      NOW,
    );
    expect(q).toEqual({
      view: "unpaid",
      payment: "paid",
      fulfillment: null,
      status: null,
      date: null,
      q: "yui",
    });
  });

  it("caps the search length", () => {
    const q = parseOrderListQuery(new URLSearchParams(`q=${"a".repeat(500)}`));
    expect(q.q).toHaveLength(100);
  });
});

describe("orderNeighbours (source pin)", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(
    new URL("./admin-orders.ts", import.meta.url),
    "utf8",
  );
  it("walks the same filtered list the operator came from", () => {
    expect(src).toMatch(
      /orderNeighbours[\s\S]*parseOrderListQuery\(new URLSearchParams\(from\)/,
    );
    expect(src).toMatch(/orderNeighbours[\s\S]*where\(orderListWhere\(q\)\)/);
  });
});
