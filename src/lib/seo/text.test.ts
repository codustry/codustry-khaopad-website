import { describe, expect, it } from "vitest";
import {
  markdownToPlainText,
  metaDescriptionFromMarkdown,
  truncateText,
} from "./text";
import { applyTitleTemplate, titleTemplateError } from "./title-template";

const graphemes = (s: string) => [
  ...new Intl.Segmenter("th", { granularity: "grapheme" }).segment(s),
];

describe("markdownToPlainText", () => {
  it("drops Markdown syntax, links, images and raw HTML", () => {
    const md = [
      "## Soft **cotton** tee",
      "",
      "Made in [Chiang Mai](https://example.com). ![a photo](x.jpg)",
      "",
      "- breathable",
      "- <script>alert(1)</script>pre-washed",
    ].join("\n");
    expect(markdownToPlainText(md)).toBe(
      "Soft cotton tee Made in Chiang Mai. breathable pre-washed",
    );
  });

  it("decodes entities and keeps block boundaries as spaces", () => {
    expect(markdownToPlainText("Fish &amp; chips\n\nSecond")).toBe(
      "Fish & chips Second",
    );
    expect(markdownToPlainText("")).toBe("");
    expect(markdownToPlainText(null)).toBe("");
  });
});

describe("truncateText", () => {
  it("returns short text unchanged", () => {
    expect(truncateText("Short text", 155)).toBe("Short text");
  });

  it("cuts English on a word boundary and adds an ellipsis", () => {
    const out = truncateText("The quick brown fox jumps over the lazy dog", 20);
    expect(out).toBe("The quick brown fox…");
    expect(out.length).toBeLessThanOrEqual(20);
  });

  it("cuts unspaced Thai at a word boundary, never inside a cluster", () => {
    const thai = "น้ำหอมกลิ่นกุหลาบสำหรับผู้หญิงติดทนนานตลอดวัน";
    const out = truncateText(thai, 15, "th");
    expect(graphemes(out).length).toBeLessThanOrEqual(15);
    expect(out.endsWith("…")).toBe(true);
    const kept = out.slice(0, -1);
    // The kept part is a prefix made of whole words of the original.
    expect(thai.startsWith(kept)).toBe(true);
    const words = [
      ...new Intl.Segmenter("th", { granularity: "word" }).segment(thai),
    ].map((s) => s.segment);
    let acc = "";
    const boundaries = new Set([""]);
    for (const w of words) boundaries.add((acc += w));
    expect(boundaries.has(kept)).toBe(true);
    // No dangling combining mark (tone mark / vowel) at the cut.
    expect(/[ัิ-ฺ็-๎]$/.test(kept)).toBe(false);
  });

  it("falls back to a grapheme cut for one over-long word", () => {
    const out = truncateText("a".repeat(50), 10);
    expect(out).toBe(`${"a".repeat(9)}…`);
  });
});

describe("metaDescriptionFromMarkdown", () => {
  it("is plain text within the limit, or undefined when empty", () => {
    const md = `# Title\n\n${"word ".repeat(80)}`;
    const out = metaDescriptionFromMarkdown(md)!;
    expect(out).not.toMatch(/[#*[\]]/);
    expect(out.length).toBeLessThanOrEqual(155);
    expect(metaDescriptionFromMarkdown("")).toBeUndefined();
  });
});

describe("applyTitleTemplate", () => {
  const site = "Example Store";
  it("fills {title} and {site}", () => {
    expect(
      applyTitleTemplate("Canvas Tote", {
        template: "{title} | {site}",
        siteName: site,
      }),
    ).toBe("Canvas Tote | Example Store");
  });

  it("leaves the title alone without a usable template", () => {
    expect(applyTitleTemplate("Tote", { template: "", siteName: site })).toBe(
      "Tote",
    );
    expect(
      applyTitleTemplate("Tote", { template: "{site}", siteName: site }),
    ).toBe("Tote");
    expect(applyTitleTemplate("Tote", {})).toBe("Tote");
  });

  it("does not repeat the site name when the title is the site name", () => {
    expect(
      applyTitleTemplate(site, {
        template: "{title} | {site}",
        siteName: site,
      }),
    ).toBe(site);
  });

  it("validates templates", () => {
    expect(titleTemplateError("")).toBeNull();
    expect(titleTemplateError("{title} — {site}")).toBeNull();
    expect(titleTemplateError("{site}")).toBe("missing_title");
    expect(titleTemplateError(`{title}${"x".repeat(130)}`)).toBe("too_long");
  });
});
