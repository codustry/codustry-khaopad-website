import { describe, expect, it } from "vitest";
import { siteHostsFrom, validateWebhookUrl } from "./url";

describe("validateWebhookUrl", () => {
  it("accepts an https URL on a public hostname", () => {
    expect(validateWebhookUrl(" https://hooks.example.com/x?y=1 ")).toEqual({
      ok: true,
      url: "https://hooks.example.com/x?y=1",
    });
    expect(validateWebhookUrl("https://hooks.example.com:8443/x").ok).toBe(
      true,
    );
  });

  it("refuses http unless allowHttp", () => {
    expect(validateWebhookUrl("http://hooks.example.com").ok).toBe(false);
    expect(
      validateWebhookUrl("http://hooks.example.com", { allowHttp: true }).ok,
    ).toBe(true);
  });

  it("refuses other schemes, garbage and credentials", () => {
    for (const bad of [
      "",
      "not a url",
      "javascript:alert(1)",
      "ftp://hooks.example.com",
      "file:///etc/passwd",
      "https://user:pass@hooks.example.com",
    ]) {
      expect(validateWebhookUrl(bad).ok, bad).toBe(false);
    }
  });

  it("refuses local names and IP literals in any notation", () => {
    for (const bad of [
      "https://localhost/x",
      "https://LOCALHOST./x",
      "https://api.localhost/x",
      "https://printer.local/x",
      "https://svc.internal/x",
      "https://intranet/x",
      "https://127.0.0.1/x",
      "https://2130706433/x",
      "https://0x7f.1/x",
      "https://10.0.0.1/x",
      "https://169.254.169.254/latest",
      "https://[::1]/x",
      "https://[fd00::1]/x",
    ]) {
      expect(validateWebhookUrl(bad).ok, bad).toBe(false);
    }
  });

  it("refuses this site's own hosts", () => {
    const siteHosts = siteHostsFrom(new URL("https://cms.example.org/admin"), {
      PUBLIC_SITE_URL: "https://www.example.org",
    });
    expect(siteHosts).toEqual(["cms.example.org", "www.example.org"]);
    expect(
      validateWebhookUrl("https://WWW.example.org/api", { siteHosts }).ok,
    ).toBe(false);
    expect(
      validateWebhookUrl("https://cms.example.org:443/x", { siteHosts }).ok,
    ).toBe(false);
    expect(
      validateWebhookUrl("https://hooks.example.org/x", { siteHosts }).ok,
    ).toBe(true);
  });
});
