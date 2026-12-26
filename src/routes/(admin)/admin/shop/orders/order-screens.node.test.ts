/**
 * Orders screens (M2a): source pins for the rules that matter and are
 * easy to lose in a refactor.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const detail = read("./[id]/+page.svelte");
const detailServer = read("./[id]/+page.server.ts");
const list = read("./+page.svelte");

describe("order detail", () => {
  it("cancels only unpaid orders, through the existing service path", () => {
    expect(detailServer).toMatch(/cancel: async/);
    expect(detailServer).toMatch(/order\.financialStatus !== "pending"/);
    expect(detailServer).toContain("svc.markCancelled(");
    expect(detailServer).toMatch(
      /logAudit\(env\.DB, locals\.user\.id, "order\.cancelled"/,
    );
  });

  it("keeps the refund idempotency key and the ledger cap guard", () => {
    expect(detail).toContain(
      'name="idempotencyKey" value={data.refundIdempotencyKey}',
    );
    expect(detail).toMatch(/refundSatang > data\.refundableSatang/);
  });

  it("has a state-driven primary action and record arrows", () => {
    expect(detail).toMatch(/const primaryAction = \$derived\.by/);
    expect(detail).toContain("stickyPrimary");
    expect(detail).toMatch(/pagination=\{\{/);
    expect(detailServer).toContain("orderNeighbours(orm, from, params.id)");
  });

  it("has no hard-coded English headings left (all copy via messages)", () => {
    for (const s of [
      "Timeline</h2>",
      "Lifecycle",
      "Issue refund",
      "Shipping to",
      "Mark fulfilled",
    ]) {
      expect(detail).not.toContain(s);
    }
    expect(detail).not.toMatch(/(?<![\w.$])confirm\(/);
  });
});

describe("orders list", () => {
  it("links rows with the list query so prev/next follow the same list", () => {
    expect(list).toMatch(/\?from=\$\{encodeURIComponent\(fromQuery\)\}/);
  });

  it("shows the total on the phone card", () => {
    expect(list).toMatch(/mobileRow=\{mobileCard\}/);
    expect(list).toMatch(
      /snippet mobileCard[\s\S]*formatMoney\(order\.totalSatang/,
    );
  });

  it("surfaces refund due: a tab and a badge on the row and phone card", () => {
    expect(list).toContain("value: 'refund_due'");
    expect(list).toMatch(
      /snippet fulfillmentCell[\s\S]*?@render refundDueBadge\(order\)/,
    );
    expect(list).toMatch(
      /snippet mobileCard[\s\S]*?@render refundDueBadge\(order\)/,
    );
    expect(list).toMatch(/order\.refundDueSatang > 0/);
  });
});
