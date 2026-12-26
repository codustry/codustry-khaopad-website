import { describe, expect, it } from "vitest";
import { isValidEmail } from "./email";
import { validateSubmission } from "$lib/server/forms";
import type { FormRecord } from "$lib/server/content/types";

describe("isValidEmail", () => {
  it("accepts ordinary and internationalised addresses", () => {
    for (const ok of [
      "a@b.co",
      "first.last+tag@sub.example.com",
      "ผู้ใช้@ตัวอย่าง.ไทย",
      "user@xn--72c1a1bt4awk9o.xn--o3cw4h",
    ]) {
      expect(isValidEmail(ok), ok).toBe(true);
    }
  });

  it("rejects malformed shapes", () => {
    for (const bad of [
      "",
      "plain",
      "a@b",
      "@b.co",
      "a@.co",
      "a@b.",
      "a@b..co",
      "a@@b.co",
      "a b@c.co",
      `${"a".repeat(250)}@b.co`,
    ]) {
      expect(isValidEmail(bad), JSON.stringify(bad)).toBe(false);
    }
  });

  it("rejects zero-width, bidi, control and combining characters", () => {
    for (const ch of [
      "​", // zero-width space
      "‌", // ZWNJ
      "‍", // ZWJ
      "⁠", // word joiner
      "﻿", // BOM
      "­", // soft hyphen
      "‮", // right-to-left override
      "⁦", // left-to-right isolate
      "‏", // right-to-left mark
      "\u0000",
      "\u0007",
      " ", // no-break space
      "́", // combining acute accent
    ]) {
      expect(
        isValidEmail(`adm${ch}in@example.com`),
        ch.codePointAt(0)!.toString(16),
      ).toBe(false);
      expect(isValidEmail(`admin@exa${ch}mple.com`)).toBe(false);
    }
  });

  it("rejects a combining mark at the start or after punctuation", () => {
    expect(isValidEmail("\u0e49a@example.com")).toBe(false);
    expect(isValidEmail("a.\u0e49b@example.com")).toBe(false);
    expect(isValidEmail("a@\u0e49example.com")).toBe(false);
  });

  it("is what public form validation uses", () => {
    const form = {
      fields: [
        { name: "email", label: "Email", kind: "email", required: true },
      ],
    } as unknown as FormRecord;
    expect(validateSubmission(form, { email: "a@b.co" }).ok).toBe(true);
    expect(validateSubmission(form, { email: "a​@b.co" }).ok).toBe(false);
  });
});
