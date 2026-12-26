import { describe, expect, it } from "vitest";
import {
  formatAdminDate,
  formatDate,
  formatDateTime,
  formatMoney,
  formatNumber,
  formatPercent,
  formatRelativeTime,
  startOfDayInZone,
} from "./format";

// 24 Dec 2026, 17:07 in Bangkok (UTC+7).
const NOW = new Date("2026-12-24T10:07:00Z");

describe("formatMoney", () => {
  it("uses the baht sign in both locales, never the THB code", () => {
    expect(formatMoney(180480, "en")).toBe("฿1,804.80");
    expect(formatMoney(180480, "th")).toBe("฿1,804.80");
  });

  it("keeps two decimals and the sign of refunds", () => {
    expect(formatMoney(5000, "en")).toBe("฿50.00");
    expect(formatMoney(-5000, "en")).toBe("-฿50.00");
    expect(formatMoney(0, "th")).toBe("฿0.00");
  });

  it("renders a dash for missing values", () => {
    expect(formatMoney(null, "en")).toBe("—");
    expect(formatMoney(undefined, "th")).toBe("—");
  });
});

describe("formatNumber / formatPercent", () => {
  it("groups thousands", () => {
    expect(formatNumber(1234567, "en")).toBe("1,234,567");
    expect(formatNumber(1234567, "th")).toBe("1,234,567");
    expect(formatNumber(null, "en")).toBe("—");
  });

  it("formats ratios as percentages", () => {
    expect(formatPercent(0.1234, "en")).toBe("12.3%");
    expect(formatPercent(0.5, "th")).toBe("50%");
  });
});

describe("formatAdminDate", () => {
  it("says Today / Yesterday with a 24-hour time", () => {
    expect(formatAdminDate("2026-12-24T10:07:00Z", "en", { now: NOW })).toBe(
      "Today 17:07",
    );
    expect(formatAdminDate("2026-12-23T11:14:00Z", "en", { now: NOW })).toBe(
      "Yesterday 18:14",
    );
    expect(formatAdminDate("2026-12-24T10:07:00Z", "th", { now: NOW })).toBe(
      "วันนี้ 17:07",
    );
    expect(formatAdminDate("2026-12-23T11:14:00Z", "th", { now: NOW })).toBe(
      "เมื่อวาน 18:14",
    );
  });

  it("uses the shop's day, not UTC's", () => {
    // 23 Dec 18:30 UTC is already 24 Dec 01:30 in Bangkok.
    expect(formatAdminDate("2026-12-23T18:30:00Z", "en", { now: NOW })).toBe(
      "Today 01:30",
    );
  });

  it("drops the year inside the current year and keeps it otherwise", () => {
    expect(formatAdminDate("2026-03-05T03:00:00Z", "en", { now: NOW })).toBe(
      "5 Mar",
    );
    expect(formatAdminDate("2025-12-24T03:00:00Z", "en", { now: NOW })).toBe(
      "24 Dec 2025",
    );
    expect(formatAdminDate("2026-03-05T03:00:00Z", "th", { now: NOW })).toBe(
      "5 มี.ค.",
    );
  });

  it("writes Thai dates with the Gregorian year, not the Buddhist era", () => {
    const out = formatAdminDate("2025-12-24T03:00:00Z", "th", { now: NOW });
    expect(out).toBe("24 ธ.ค. 2025");
    expect(out).not.toContain("2568");
  });

  it("can append the time to older dates", () => {
    expect(
      formatAdminDate("2026-03-05T03:00:00Z", "en", {
        now: NOW,
        withTime: true,
      }),
    ).toBe("5 Mar, 10:00");
  });

  it("renders a dash for missing or invalid input", () => {
    expect(formatAdminDate(null, "en")).toBe("—");
    expect(formatAdminDate("not a date", "en")).toBe("—");
  });
});

describe("formatDateTime / formatDate", () => {
  it("gives a full, non-relative timestamp", () => {
    expect(formatDateTime("2026-12-24T10:07:00Z", "en")).toBe(
      "24 Dec 2026, 17:07",
    );
    expect(formatDateTime("2026-12-24T10:07:00Z", "th")).toBe(
      "24 ธ.ค. 2026 17:07",
    );
    expect(formatDate("2026-12-24T10:07:00Z", "th")).toBe("24 ธ.ค. 2026");
  });
});

describe("startOfDayInZone", () => {
  it("uses the Bangkok calendar day, not the UTC one", () => {
    // 05:30 in Bangkok on 26 Dec is still 25 Dec in UTC.
    const now = new Date("2026-12-25T22:30:00.000Z");
    expect(startOfDayInZone(now).toISOString()).toBe(
      "2026-12-25T17:00:00.000Z",
    );
    // 23:59 in Bangkok on 25 Dec.
    expect(
      startOfDayInZone(new Date("2026-12-25T16:59:00.000Z")).toISOString(),
    ).toBe("2026-12-24T17:00:00.000Z");
    expect(
      startOfDayInZone(
        new Date("2026-12-25T10:00:00.000Z"),
        "UTC",
      ).toISOString(),
    ).toBe("2026-12-25T00:00:00.000Z");
  });
});

describe("formatRelativeTime", () => {
  it("speaks the admin's language", () => {
    const at = new Date("2026-12-24T10:00:00Z");
    const minsAgo = new Date(at.getTime() - 5 * 60_000);
    expect(formatRelativeTime(minsAgo, "en", at)).toMatch(/5 min\.? ago/);
    expect(formatRelativeTime(minsAgo, "th", at)).toMatch(/5 นาที/);
    expect(formatRelativeTime(minsAgo, "th", at)).not.toMatch(/[a-z]/);
    const later = new Date(at.getTime() + 3 * 3600_000);
    expect(formatRelativeTime(later, "th", at)).toMatch(/3 ชม|3 ชั่วโมง/);
    expect(formatRelativeTime(null, "th", at)).toBe("—");
  });
});
