import { describe, expect, it } from "vitest";
import {
  CLOUDFLARE_WEB_ANALYTICS_CSP,
  TURNSTILE_CSP,
  extendCsp,
  mergeCspAdditions,
} from "./csp";

const BASE =
  "default-src 'self'; script-src 'self' 'nonce-abc'; connect-src 'self'; object-src 'none'; frame-ancestors 'none'";

const directive = (policy: string, name: string) =>
  policy
    .split(";")
    .map((p) => p.trim())
    .find((p) => p.startsWith(`${name} `));

describe("extendCsp", () => {
  it("adds the Web Analytics origins to script-src and connect-src only", () => {
    const out = extendCsp(BASE, CLOUDFLARE_WEB_ANALYTICS_CSP);
    expect(directive(out, "script-src")).toBe(
      "script-src 'self' 'nonce-abc' https://static.cloudflareinsights.com",
    );
    expect(directive(out, "connect-src")).toBe(
      "connect-src 'self' https://cloudflareinsights.com",
    );
    expect(directive(out, "default-src")).toBe("default-src 'self'");
    expect(directive(out, "object-src")).toBe("object-src 'none'");
    expect(directive(out, "frame-ancestors")).toBe("frame-ancestors 'none'");
  });

  it("creates a missing directive from default-src", () => {
    const out = extendCsp(BASE, TURNSTILE_CSP);
    expect(directive(out, "frame-src")).toBe(
      "frame-src 'self' https://challenges.cloudflare.com",
    );
  });

  it("is idempotent and refuses non-origin sources", () => {
    const once = extendCsp(BASE, CLOUDFLARE_WEB_ANALYTICS_CSP);
    expect(extendCsp(once, CLOUDFLARE_WEB_ANALYTICS_CSP)).toBe(once);
    const out = extendCsp(BASE, {
      "script-src": ["'unsafe-inline'", "*", "https://ok.example; x"],
    });
    expect(directive(out, "script-src")).toBe("script-src 'self' 'nonce-abc'");
  });
});

describe("mergeCspAdditions", () => {
  it("merges and de-duplicates; null when nothing applies", () => {
    expect(mergeCspAdditions(null, undefined)).toBeNull();
    const m = mergeCspAdditions(
      CLOUDFLARE_WEB_ANALYTICS_CSP,
      TURNSTILE_CSP,
      CLOUDFLARE_WEB_ANALYTICS_CSP,
    )!;
    expect(m["script-src"]).toEqual([
      "https://static.cloudflareinsights.com",
      "https://challenges.cloudflare.com",
    ]);
    expect(m["frame-src"]).toEqual(["https://challenges.cloudflare.com"]);
  });
});
