import { describe, expect, it } from "vitest";
import { parseLogMarkers } from "./repo";

describe("parseLogMarkers", () => {
  it("reads conflict, workflow and bookmark markers from a job log", () => {
    const log = [
      "2026-12-25T10:00:00.0000000Z ##[group]Run cp scripts/khaopad-update-merge.sh",
      '2026-12-25T10:00:00.1000000Z \u001b[36;1mfor f in "${files[@]}"; do echo "KHAOPAD_CONFLICT ${f}"; done\u001b[0m',
      "2026-12-25T10:00:01.0000000Z CONFLICT (content): Merge conflict in src/app.css",
      "2026-12-25T10:00:01.1000000Z KHAOPAD_CONFLICT src/app.css",
      "2026-12-25T10:00:01.2000000Z KHAOPAD_CONFLICT wrangler.toml",
      "2026-12-25T10:00:01.2000000Z KHAOPAD_CONFLICT wrangler.toml",
      "2026-12-25T10:00:01.3000000Z KHAOPAD_WORKFLOW_CHANGE .github/workflows/ci.yml",
      "2026-12-25T10:00:01.4000000Z KHAOPAD_WORKFLOW_REVIEW .github/workflows/deploy.yml",
      "2026-12-25T10:00:01.5000000Z KHAOPAD_WORKFLOW_REVIEW .github/workflows/deploy.yml",
      "2026-12-25T10:00:02.0000000Z KHAOPAD_D1_BOOKMARK 00000085-0000024c-00004c6d-8e61117bf38d7adb71b934ebbf891683",
    ].join("\n");
    expect(parseLogMarkers(log)).toEqual({
      conflicts: ["src/app.css", "wrangler.toml"],
      workflowChanges: [".github/workflows/ci.yml"],
      workflowReview: [".github/workflows/deploy.yml"],
      bookmark: "00000085-0000024c-00004c6d-8e61117bf38d7adb71b934ebbf891683",
    });
  });

  it("ignores the echoed script line and malformed values", () => {
    const log = [
      'echo "KHAOPAD_CONFLICT ${f}"',
      "2026-12-25T10:00:00Z some text KHAOPAD_CONFLICT inline.ts",
      "2026-12-25T10:00:00Z KHAOPAD_CONFLICT <script>alert(1)</script>",
      "2026-12-25T10:00:00Z KHAOPAD_D1_BOOKMARK not-a-bookmark!",
      "2026-12-25T10:00:00Z KHAOPAD_OTHER x.ts",
      "2026-12-25T10:00:00Z KHAOPAD_WORKFLOW_REVIEW ../$(id)",
    ].join("\r\n");
    expect(parseLogMarkers(log)).toEqual({
      conflicts: [],
      workflowChanges: [],
      workflowReview: [],
      bookmark: null,
    });
  });

  it("caps the number of files it reports", () => {
    const log = Array.from(
      { length: 500 },
      (_, i) => `KHAOPAD_CONFLICT f${i}.ts`,
    ).join("\n");
    expect(parseLogMarkers(log).conflicts).toHaveLength(200);
  });
});
