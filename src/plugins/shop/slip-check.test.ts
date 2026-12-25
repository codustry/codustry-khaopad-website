/**
 * Pure slip rules: the assessment, staff decision gates, settings,
 * upload sniffing and the unapplied-reason codes.
 */
import { describe, expect, it } from "vitest";
import {
  approvable,
  assessSlip,
  sameTransRef,
  parseChecks,
  rejectable,
  slipLedgerRef,
  slipRefLabel,
} from "./slip-check";
import {
  DEFAULT_SLIP_SETTINGS,
  parseSlipSettings,
  sniffSlipImage,
} from "./slip-settings";
import type { SlipFacts } from "./slip-verify";
import { parseUnappliedNote, unappliedNote } from "./unapplied-reason";

const PLACED = new Date("2026-11-09T07:00:00Z");
const facts = (over: Partial<SlipFacts> = {}): SlipFacts => ({
  transRef: "T1",
  amountSatang: 18500,
  at: new Date("2026-11-09T07:30:00Z"),
  receiverProxy: "08xxxxxxxx89",
  duplicate: false,
  ...over,
});

describe("assessSlip", () => {
  it("a provider confirmation of a different ref than the QR names is not approved", () => {
    const verified = (transRef: string | null) =>
      assessSlip({
        qrRead: true,
        qrTransRef: "REF000040",
        duplicate: false,
        provider: {
          kind: "verdict",
          verdict: {
            status: "verified",
            facts: facts({ transRef }),
            receiverChecked: true,
          },
        },
        orderPlacedAt: PLACED,
      });
    expect(verified("REF000040").status).toBe("approved");
    // Case does not matter: banks print one case, the QR text may not.
    expect(verified("ref000040").status).toBe("approved");
    for (const other of ["REF000041", null, ""]) {
      expect(verified(other)).toMatchObject({
        status: "needs_review",
        providerNote: "ref_mismatch",
      });
    }
    expect(sameTransRef(" abc123 ", "ABC123")).toBe(true);
    expect(sameTransRef(null, null)).toBe(false);
  });

  it("our duplicate is a hard block, whatever the provider says", () => {
    const a = assessSlip({
      qrRead: true,
      qrTransRef: "T1",
      duplicate: true,
      provider: { kind: "skipped" },
      orderPlacedAt: PLACED,
    });
    expect(a.status).toBe("duplicate");
    expect(a.checks.duplicate).toBe("used");
    expect(approvable(a.status)).toBe(false);
    expect(rejectable(a.status)).toBe(true);
  });

  it("provider verified + receiver seen + date ok → approved", () => {
    const a = assessSlip({
      qrRead: true,
      qrTransRef: "T1",
      duplicate: false,
      provider: {
        kind: "verdict",
        verdict: { status: "verified", facts: facts(), receiverChecked: true },
      },
      orderPlacedAt: PLACED,
    });
    expect(a).toMatchObject({
      status: "approved",
      providerStatus: "verified",
      slipAmountSatang: 18500,
      checks: {
        qr: "read",
        duplicate: "clear",
        amount: "ok",
        receiver: "ok",
        date: "ok",
      },
    });
  });

  it("receiver hidden → needs_review (real money, unknown account)", () => {
    const a = assessSlip({
      qrRead: true,
      qrTransRef: "T1",
      duplicate: false,
      provider: {
        kind: "verdict",
        verdict: { status: "verified", facts: facts(), receiverChecked: false },
      },
      orderPlacedAt: PLACED,
    });
    expect(a.status).toBe("needs_review");
    expect(a.checks.receiver).toBe("unknown");
  });

  it("a slip from before the order (beyond 1 h grace) → mismatch", () => {
    const a = assessSlip({
      qrRead: true,
      qrTransRef: "T1",
      duplicate: false,
      provider: {
        kind: "verdict",
        verdict: {
          status: "verified",
          facts: facts({ at: new Date("2026-11-09T05:30:00Z") }),
          receiverChecked: true,
        },
      },
      orderPlacedAt: PLACED,
    });
    expect(a.status).toBe("mismatch");
    expect(a.checks.date).toBe("before_order");
  });

  it.each([
    ["amount_short", { amount: "short" }],
    ["amount_over", { amount: "over" }],
    ["receiver", { receiver: "mismatch" }],
    ["old", { date: "old" }],
    ["future", { date: "future" }],
    ["duplicate", { duplicate: "provider" }],
    ["not_found", { found: false }],
  ] as const)("provider rejection %s → mismatch", (reason, check) => {
    const a = assessSlip({
      qrRead: true,
      qrTransRef: "T1",
      duplicate: false,
      provider: {
        kind: "verdict",
        verdict: {
          status: "rejected",
          reason,
          facts: reason === "not_found" ? null : facts(),
        },
      },
      orderPlacedAt: PLACED,
    });
    expect(a.status).toBe("mismatch");
    expect(a.providerNote).toBe(reason);
    expect(a.checks).toMatchObject(check);
    expect(approvable(a.status)).toBe(true);
  });

  it("provider down, not configured, or no QR → needs_review", () => {
    const down = assessSlip({
      qrRead: true,
      qrTransRef: "T1",
      duplicate: false,
      provider: {
        kind: "verdict",
        verdict: { status: "unavailable", detail: "easyslip timeout" },
      },
      orderPlacedAt: PLACED,
    });
    expect(down).toMatchObject({
      status: "needs_review",
      providerStatus: "unavailable",
      providerNote: "easyslip timeout",
    });
    expect(
      assessSlip({
        qrRead: true,
        qrTransRef: "T1",
        duplicate: false,
        provider: { kind: "not_configured" },
        orderPlacedAt: PLACED,
      }).status,
    ).toBe("needs_review");
    const noQr = assessSlip({
      qrRead: false,
      qrTransRef: null,
      duplicate: false,
      provider: { kind: "skipped" },
      orderPlacedAt: PLACED,
    });
    expect(noQr).toMatchObject({
      status: "needs_review",
      checks: { qr: "unreadable", duplicate: "unknown" },
    });
  });
});

describe("decision gates and helpers", () => {
  it("approved and rejected checks are final", () => {
    for (const s of ["approved", "rejected"]) {
      expect(approvable(s)).toBe(false);
      expect(rejectable(s)).toBe(false);
    }
  });
  it("labels and ledger refs", () => {
    expect(slipRefLabel("014:ABC123")).toBe("SCB · ABC123");
    expect(slipRefLabel("999:ABC123")).toBe("999 · ABC123");
    expect(slipRefLabel(null)).toBeNull();
    expect(slipLedgerRef("014:ABC123")).toBe("slip:014:ABC123");
  });
  it("corrupt checks JSON reads as unknown", () => {
    expect(parseChecks("{nope")).toMatchObject({
      amount: "unknown",
      qr: "unreadable",
    });
    expect(parseChecks('{"amount":"ok"}').amount).toBe("ok");
  });
});

describe("slip settings", () => {
  it("defaults are safe: uploads off, auto-approve off, 365-day retention", () => {
    expect(parseSlipSettings(null)).toEqual(DEFAULT_SLIP_SETTINGS);
    expect(DEFAULT_SLIP_SETTINGS).toMatchObject({
      uploadsEnabled: false,
      autoApprove: false,
      retentionDays: 365,
    });
  });
  it("only true is true; out-of-range numbers fall back", () => {
    expect(
      parseSlipSettings({
        uploadsEnabled: "yes",
        autoApprove: 1,
        retentionDays: 5,
        maxAgeHours: 999,
      }),
    ).toEqual(DEFAULT_SLIP_SETTINGS);
    expect(
      parseSlipSettings('{"uploadsEnabled":true,"retentionDays":90}'),
    ).toMatchObject({ uploadsEnabled: true, retentionDays: 90 });
  });
});

describe("sniffSlipImage (never trusts the client's type)", () => {
  it("reads JPEG, PNG and WebP magic bytes", () => {
    expect(sniffSlipImage(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe(
      "image/jpeg",
    );
    expect(
      sniffSlipImage(
        new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      ),
    ).toBe("image/png");
    const webp = new TextEncoder().encode("RIFF\0\0\0\0WEBPVP8 ");
    expect(sniffSlipImage(webp)).toBe("image/webp");
  });
  it("refuses SVG, HTML, PDF and empty input", () => {
    for (const s of ["<svg xmlns=", "<!doctype html>", "%PDF-1.7", ""]) {
      expect(sniffSlipImage(new TextEncoder().encode(s))).toBeNull();
    }
  });
});

describe("unapplied reason codes", () => {
  it("round-trips a code with params", () => {
    const note = unappliedNote("amount_mismatch", {
      reported: 100,
      total: 25000,
    });
    expect(note).toBe("ux:amount_mismatch;reported=100;total=25000");
    expect(parseUnappliedNote(note)).toEqual({
      code: "amount_mismatch",
      params: { reported: "100", total: "25000" },
    });
  });
  it("legacy English text and unknown codes are not codes", () => {
    expect(
      parseUnappliedNote("unapplied: amount 100 != order total 25000"),
    ).toBeNull();
    expect(parseUnappliedNote("ux:something_else")).toBeNull();
    expect(parseUnappliedNote(null)).toBeNull();
  });
  it("drops params that are not short tokens", () => {
    expect(unappliedNote("not_payable", { status: "can celled; x=1" })).toBe(
      "ux:not_payable",
    );
  });
});
