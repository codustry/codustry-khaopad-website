import { describe, expect, it } from "vitest";
import { submissionEntries } from "./submission-entries";
import type { FormField } from "$lib/server/content/types";

const fields: FormField[] = [
  { name: "name", kind: "text", label: "ชื่อของคุณ", required: true },
  { name: "email", kind: "email", label: "อีเมล" },
  { name: "consent", kind: "checkbox", label: "  " },
];

describe("submissionEntries", () => {
  it("labels values with the field label, in field order", () => {
    expect(
      submissionEntries(fields, { email: "a@b.co", name: "สมหญิง" }),
    ).toEqual([
      { key: "name", label: "ชื่อของคุณ", value: "สมหญิง" },
      { key: "email", label: "อีเมล", value: "a@b.co" },
    ]);
  });

  it("falls back to the key for a blank label and for removed fields", () => {
    expect(submissionEntries(fields, { consent: "on", old: "x" })).toEqual([
      { key: "consent", label: "consent", value: "on" },
      { key: "old", label: "old", value: "x" },
    ]);
  });
});
