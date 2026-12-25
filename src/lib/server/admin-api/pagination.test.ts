import { describe, expect, it } from "vitest";
import {
  decodeCursor,
  encodeCursor,
  pageFromRows,
  parseIsoParam,
  parseListParams,
} from "./pagination";
import { AdminApiError } from "./errors";

const params = (q: string) =>
  parseListParams(new URL(`https://x.test/api?${q}`));

describe("admin api pagination", () => {
  it("defaults: limit 50, newest first", () => {
    expect(params("")).toEqual({
      limit: 50,
      updatedSince: null,
      order: "desc",
      after: null,
    });
  });

  it("updated_since switches to oldest first and normalises the timestamp", () => {
    const p = params("updated_since=2026-12-25T07:00:00%2B07:00");
    expect(p.order).toBe("asc");
    expect(p.updatedSince).toBe("2026-12-25T00:00:00.000Z");
  });

  it("round-trips a cursor, including non-ASCII ids", () => {
    const c = encodeCursor({
      u: "2026-12-25T00:00:00.000Z",
      i: "ออเดอร์-1",
      d: "a",
    });
    expect(c).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(decodeCursor(c)).toEqual({
      u: "2026-12-25T00:00:00.000Z",
      i: "ออเดอร์-1",
      d: "a",
    });
  });

  it("rejects bad limit, timestamp and cursor with invalid_request", () => {
    for (const q of [
      "limit=0",
      "limit=101",
      "limit=2.5",
      "updated_since=2026-12-25",
      "cursor=abc",
    ]) {
      expect(() => params(q), q).toThrow(AdminApiError);
    }
    expect(() => parseIsoParam("not a date", "x")).toThrow(/ISO-8601/);
  });

  it("pageFromRows trims the probe row and sets next_cursor only when more remain", () => {
    const p = params("limit=2");
    const rows = [1, 2, 3].map((i) => ({ u: `t${i}`, i: `id${i}` }));
    const more = pageFromRows(rows, p, (r) => r);
    expect(more.rows).toHaveLength(2);
    expect(more.has_more).toBe(true);
    expect(decodeCursor(more.next_cursor!)).toEqual({
      u: "t2",
      i: "id2",
      d: "d",
    });
    const last = pageFromRows(rows.slice(0, 2), p, (r) => r);
    expect(last).toMatchObject({ has_more: false, next_cursor: null });
  });
});
