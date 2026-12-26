import { describe, expect, it, vi } from "vitest";

vi.mock("$lib/paraglide/messages", () => ({
  admin_article_schedule: () => "Schedule",
  cms_publish: () => "Publish",
  cms_save_draft: () => "Save draft",
  cms_save: () => "Save",
}));

const { displayStatus, newArticleSubmitLabel } =
  await import("./article-status");

const NOW = Date.parse("2026-12-26T00:00:00Z");

describe("displayStatus", () => {
  it("shows a published article with a future date as scheduled", () => {
    expect(
      displayStatus(
        { status: "published", publishedAt: "2027-03-01T02:00:00Z" },
        NOW,
      ),
    ).toBe("scheduled");
  });

  it("keeps published for a past or missing date, and other statuses as is", () => {
    expect(
      displayStatus(
        { status: "published", publishedAt: "2026-01-01T00:00:00Z" },
        NOW,
      ),
    ).toBe("published");
    expect(displayStatus({ status: "published", publishedAt: null }, NOW)).toBe(
      "published",
    );
    expect(
      displayStatus(
        { status: "draft", publishedAt: "2027-03-01T02:00:00Z" },
        NOW,
      ),
    ).toBe("draft");
  });
});

describe("newArticleSubmitLabel", () => {
  it("follows the chosen status", () => {
    expect(newArticleSubmitLabel("draft", false)).toBe("Save draft");
    expect(newArticleSubmitLabel("published", false)).toBe("Publish");
    expect(newArticleSubmitLabel("published", true)).toBe("Schedule");
    expect(newArticleSubmitLabel("archived", false)).toBe("Save");
  });
});
