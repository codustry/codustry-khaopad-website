import { describe, expect, it } from "vitest";
import {
  CONSENT_VERSION,
  DEFAULT_POLICY_VERSION,
  needsPrompt,
  normalizePolicyVersion,
  parseConsent,
  CF_BEACON_ID,
  CF_BEACON_SRC,
  CONSENT_COOKIE,
  emptyConsent,
  loadAnalyticsBeacon,
  readConsentCookie,
  serializeConsent,
  type BeaconDocument,
} from "./index";

const record = {
  ts: "2026-01-01T00:00:00.000Z",
  analytics: true,
  marketing: false,
  personalisation: true,
  v: CONSENT_VERSION,
  pv: "3",
  id: "anon_12345678",
};

describe("readConsentCookie", () => {
  it("returns the neutral record when there is no cookie", () => {
    expect(readConsentCookie("")).toEqual(emptyConsent());
    expect(readConsentCookie(null)).toEqual(emptyConsent());
    expect(readConsentCookie("other=1")).toEqual(emptyConsent());
  });

  it("reads single- and double-encoded values", () => {
    const once = serializeConsent(record);
    expect(readConsentCookie(`a=1; ${CONSENT_COOKIE}=${once}`)).toEqual(record);
    expect(
      readConsentCookie(`${CONSENT_COOKIE}=${encodeURIComponent(once)}; b=2`),
    ).toEqual(record);
  });

  it("tolerates garbage", () => {
    expect(readConsentCookie(`${CONSENT_COOKIE}=%E0%A4%A`)).toEqual(
      emptyConsent(),
    );
  });
});

describe("consent v2 record", () => {
  it("reads a v1 cookie as undecided, so the new purpose is asked about", () => {
    const v1 = encodeURIComponent(
      JSON.stringify({ ts: record.ts, analytics: true, marketing: true, v: 1 }),
    );
    expect(parseConsent(v1)).toEqual(emptyConsent());
  });

  it("drops a malformed anonymous id instead of trusting it", () => {
    const raw = serializeConsent({ ...record, id: "<script>" });
    expect(parseConsent(raw).id).toBe("");
  });

  it("re-prompts when the policy version changes, not otherwise", () => {
    expect(needsPrompt(emptyConsent(), "3")).toBe(true);
    expect(needsPrompt(record, "3")).toBe(false);
    expect(needsPrompt(record, "4")).toBe(true);
    // An unset operator version is the default one.
    expect(needsPrompt({ ...record, pv: DEFAULT_POLICY_VERSION }, "")).toBe(
      false,
    );
  });

  it("normalises policy versions to a short safe token", () => {
    expect(normalizePolicyVersion(" 2026-12 ")).toBe("2026-12");
    expect(normalizePolicyVersion("a b")).toBe(DEFAULT_POLICY_VERSION);
    expect(normalizePolicyVersion(undefined)).toBe(DEFAULT_POLICY_VERSION);
  });
});

describe("loadAnalyticsBeacon", () => {
  function fakeDoc() {
    const appended: Array<Record<string, unknown>> = [];
    const doc: BeaconDocument = {
      getElementById: (id) => appended.find((n) => n.id === id) ?? null,
      createElement: () => {
        const el: Record<string, unknown> & {
          id: string;
          defer: boolean;
          src: string;
          setAttribute(n: string, v: string): void;
        } = {
          id: "",
          defer: false,
          src: "",
          setAttribute(n: string, v: string) {
            el[n] = v;
          },
        };
        return el;
      },
      head: { appendChild: (n) => appended.push(n as Record<string, unknown>) },
    };
    return { doc, appended };
  }

  it("loads only with a token AND analytics consent, once", () => {
    const { doc, appended } = fakeDoc();
    expect(loadAnalyticsBeacon(doc, "", { analytics: true })).toBe(false);
    expect(loadAnalyticsBeacon(doc, "tok", { analytics: false })).toBe(false);
    expect(appended).toHaveLength(0);
    expect(loadAnalyticsBeacon(doc, "tok", { analytics: true })).toBe(true);
    expect(loadAnalyticsBeacon(doc, "tok", { analytics: true })).toBe(false);
    expect(appended).toHaveLength(1);
    expect(appended[0]).toMatchObject({
      id: CF_BEACON_ID,
      src: CF_BEACON_SRC,
      defer: true,
      "data-cf-beacon": JSON.stringify({ token: "tok" }),
    });
  });
});
