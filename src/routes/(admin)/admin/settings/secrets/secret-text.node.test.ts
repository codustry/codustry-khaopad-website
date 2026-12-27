import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { MANAGED_SECRETS } from "$lib/server/secrets/registry";

const src = readFileSync(
  new URL("./secret-text.ts", import.meta.url).pathname,
  "utf8",
);

describe("secrets page text", () => {
  it("every managed secret has a translated label and help", () => {
    for (const def of MANAGED_SECRETS) {
      expect(src, def.key).toContain(`  ${def.key}: {`);
    }
  });

  it("every secret group has a translated heading", () => {
    for (const group of new Set(MANAGED_SECRETS.map((d) => d.group))) {
      expect(src, group).toContain(`"${group}": m.`);
    }
  });
});
