import { describe, it, expect } from "vitest";
import { parseDateTimeLocal } from "./datetime-local";

/** Format an ISO instant as datetime-local in a zone with a fixed offset. */
function formatInZone(iso: string, offset: number): string {
  // offset is getTimezoneOffset(): local = UTC - offset
  const d = new Date(new Date(iso).getTime() - offset * 60_000);
  return d.toISOString().slice(0, 16);
}

describe("parseDateTimeLocal", () => {
  it("reads the value in the browser's zone, not the server's", () => {
    // Bangkok (UTC+7) => getTimezoneOffset() === -420
    expect(parseDateTimeLocal("2026-12-23T07:00", "-420")).toEqual({
      ok: true,
      iso: "2026-12-23T00:00:00.000Z",
    });
    // New York winter (UTC-5) => 300
    expect(parseDateTimeLocal("2027-01-01T09:00", 300)).toEqual({
      ok: true,
      iso: "2027-01-01T14:00:00.000Z",
    });
  });

  it("round-trips display -> save -> display without drift", () => {
    for (const offset of [-420, 300, 0, -330, 600]) {
      let iso = "2026-12-23T00:00:00.000Z";
      for (let i = 0; i < 3; i++) {
        const shown = formatInZone(iso, offset);
        const parsed = parseDateTimeLocal(shown, String(offset));
        expect(parsed.ok).toBe(true);
        iso = (parsed as { iso: string }).iso;
      }
      expect(iso).toBe("2026-12-23T00:00:00.000Z");
    }
  });

  it("treats a missing or bogus offset as UTC", () => {
    const want = { ok: true, iso: "2026-12-23T07:00:00.000Z" };
    expect(parseDateTimeLocal("2026-12-23T07:00")).toEqual(want);
    expect(parseDateTimeLocal("2026-12-23T07:00", "")).toEqual(want);
    expect(parseDateTimeLocal("2026-12-23T07:00", "abc")).toEqual(want);
    expect(parseDateTimeLocal("2026-12-23T07:00", "99999")).toEqual(want);
  });

  it("returns null for empty and rejects garbage instead of throwing", () => {
    expect(parseDateTimeLocal("")).toEqual({ ok: true, iso: null });
    expect(parseDateTimeLocal("   ")).toEqual({ ok: true, iso: null });
    expect(parseDateTimeLocal("garbage")).toEqual({ ok: false });
    expect(parseDateTimeLocal("2026-02-31T10:00")).toEqual({ ok: false });
    expect(parseDateTimeLocal("2026-13-01T10:00")).toEqual({ ok: false });
    expect(parseDateTimeLocal("2026-01-01T24:00")).toEqual({ ok: false });
  });

  it("accepts seconds", () => {
    expect(parseDateTimeLocal("2026-12-23T07:00:30", "-420")).toEqual({
      ok: true,
      iso: "2026-12-23T00:00:30.000Z",
    });
  });
});
