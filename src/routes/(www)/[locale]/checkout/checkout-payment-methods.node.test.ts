/**
 * v5.1 SF-01 / SF-10 (source assertions; vitest has no DOM here).
 * Checkout lists only configured methods, shows shoppers a localized
 * message instead of the server's English one, and each option is a
 * 44px row.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
const page = read("src/routes/(www)/[locale]/checkout/+page.svelte");
const server = read("src/routes/(www)/[locale]/checkout/+page.server.ts");
const order = read(
  "src/routes/(www)/[locale]/order/[orderNumber]/+page.svelte",
);

describe("checkout payment methods", () => {
  it("passes gateway availability and lists only offered methods", () => {
    expect(server).toContain("availableGatewayMethods(env)");
    expect(page).toContain("offeredMethods(");
    expect(page).toContain("{#each offered as o (o)}");
    // No hard-coded PromptPay default any more.
    expect(page).not.toMatch(/===\s*'th'\s*\?\s*'promptpay'\s*:\s*'card'/);
  });

  it("never shows the pay endpoint's message to the shopper", () => {
    expect(page).not.toMatch(
      /payJson\.message|body\.message \?\? m\.shop_err_payment_provider/,
    );
    expect(order).not.toMatch(
      /body\.message \?\? m\.shop_err_payment_provider/,
    );
    expect(page).toContain("payErrorMessage(payJson.code)");
    expect(order).toContain("payErrorMessage(body.code)");
  });

  it("makes each option a 44px row and shows the COD fee beside COD", () => {
    expect(page).toMatch(
      /<label\s+class="flex min-h-11[^"]*has-checked:border-primary/,
    );
    expect(page).toMatch(/o === 'cod' && codFeeSatang > 0/);
  });
});
