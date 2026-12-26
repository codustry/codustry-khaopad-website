#!/usr/bin/env node
/**
 * Admin touch-target guard.
 *
 * WHY THIS EXISTS
 *
 * Shop owners run the admin from a phone. A control smaller than 44×44 CSS
 * px (Apple HIG, Material, WCAG 2.5.5 AAA) gets mis-tapped, and in the
 * admin a mis-tap can delete media or refund an order. Sizes come from
 * the cascade, so no static rule can see them: a `size="sm"` button, an
 * `h-8` override, a native checkbox and a text link all look fine in the
 * source. Only a browser laying the page out at phone width can measure
 * them, so this signs in, opens key admin screens at 375×812 and measures
 * the box of every interactive element.
 *
 * WHAT IT MEASURES
 *
 * Every visible `a[href]`, `button`, `summary`, `select`, `textarea`,
 * non-hidden `input` and ARIA widget role. A checkbox or radio counts as
 * its label row when it has one (the label is what a thumb hits). An
 * element passes when its box is at least 44×44.
 *
 * Exempt, and only these:
 *   - links inside running text (WCAG 2.5.8's "inline" exception): an
 *     `a` laid out `display: inline` inside a block that has other text;
 *   - anything with `data-touch-exempt="<reason>"`, for the rare control
 *     that cannot grow (state the reason in the attribute);
 *   - elements inside `[inert]`, `[aria-hidden=true]` or with a box of
 *     2px or less (visually hidden inputs behind a styled control).
 *
 * USAGE
 *   node scripts/admin-touch-audit.mjs [--base <url>] [--json <file>]
 *        [--shots <dir>] [--suffix <name>] [--report-only]
 *
 * Needs a running app with seeded data (see .github/workflows/ci.yml for
 * the CI setup) and an account: ADMIN_EMAIL / ADMIN_PASSWORD, defaulting
 * to the local demo account from scripts/seed-demo-user.ts. Runs in Thai,
 * the longest labels in the catalogue and the admin's main audience.
 * Exits 1 when any measured control is under 44px.
 */
import { chromium, devices } from "playwright";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};
const BASE = arg("base", "http://127.0.0.1:4173").replace(/\/$/, "");
const JSON_OUT = arg("json", null);
const SHOTS = arg("shots", null);
const SUFFIX = arg("suffix", "");
const REPORT_ONLY = process.argv.includes("--report-only");
const EMAIL = process.env.ADMIN_EMAIL ?? "demo@khaopad.dev";
const PASSWORD = process.env.ADMIN_PASSWORD ?? "KhaoPadDemo!2026";
const MIN = 44;

/**
 * Key screens: the ones an owner opens from a phone every day, plus the
 * shared shell (top bar, account menu, tab bar) that every page carries.
 * Seed ids come from scripts/seed-shop-demo.ts.
 */
const ROUTES = [
  { name: "dashboard", path: "/admin/dashboard" },
  { name: "orders", path: "/admin/shop/orders" },
  { name: "order-detail", path: "/admin/shop/orders/seed_order_14" },
  { name: "order-detail-paid", path: "/admin/shop/orders/seed_order_13" },
  { name: "products", path: "/admin/shop/products" },
  { name: "payments", path: "/admin/shop/payments" },
  { name: "discounts", path: "/admin/shop/discounts" },
  { name: "media", path: "/admin/media" },
  { name: "articles", path: "/admin/articles" },
  { name: "reviews", path: "/admin/reviews" },
  { name: "article-new", path: "/admin/articles/new" },
  { name: "navigation", path: "/admin/navigation" },
  { name: "forms", path: "/admin/forms" },
  { name: "form-new", path: "/admin/forms/new" },
  { name: "subscribers", path: "/admin/subscribers" },
  { name: "webhooks", path: "/admin/webhooks" },
  // The account menu, opened: its rows are controls too.
  { name: "account-menu", path: "/admin/dashboard", open: "account" },
];

/** Runs in the page. Returns every interactive element under 44px. */
function measure(min) {
  const SELECTOR = [
    "a[href]",
    "button",
    "summary",
    "select",
    "textarea",
    "input:not([type=hidden])",
    "[role=button]",
    "[role=link]",
    "[role=tab]",
    "[role=menuitem]",
    "[role=menuitemradio]",
    "[role=switch]",
    "[role=checkbox]",
    "[role=radio]",
    "[role=option]",
  ].join(",");

  const name = (el) =>
    (
      el.getAttribute("aria-label") ||
      el.innerText ||
      el.value ||
      el.getAttribute("title") ||
      el.getAttribute("name") ||
      ""
    )
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 60);

  const isInlineProseLink = (el) => {
    if (el.tagName !== "A") return false;
    if (getComputedStyle(el).display !== "inline") return false;
    const block = el.parentElement?.closest("p, li, td, dd, span, div, small");
    if (!block) return false;
    const own = (el.textContent || "").trim().length;
    const all = (block.textContent || "").trim().length;
    return all > own + 1;
  };

  const out = [];
  for (const el of document.querySelectorAll(SELECTOR)) {
    if (el.closest("[inert], [aria-hidden='true']")) continue;
    if (el.closest("[data-touch-exempt]")) continue;
    const style = getComputedStyle(el);
    if (style.visibility === "hidden" || style.display === "none") continue;
    let r = el.getBoundingClientRect();
    if (r.width <= 2 || r.height <= 2) continue;
    // Disabled controls cannot be tapped; they are not targets.
    if (el.matches(":disabled")) continue;
    if (isInlineProseLink(el)) continue;

    // A checkbox or radio is hit through its label row.
    if (
      el.matches("input[type=checkbox], input[type=radio]") &&
      el.labels?.length
    ) {
      for (const label of el.labels) {
        const lr = label.getBoundingClientRect();
        if (lr.width * lr.height > r.width * r.height) r = lr;
      }
    }
    // An input inside a label is likewise hit through the label.
    const w = Math.round(r.width);
    const h = Math.round(r.height);
    if (w >= min && h >= min) continue;
    const tag =
      el.tagName.toLowerCase() +
      (el.type && el.tagName === "INPUT" ? `[${el.type}]` : "");
    out.push({ tag, name: name(el), w, h });
  }
  return out;
}

async function signIn(context) {
  const page = await context.newPage();
  await page.goto(`${BASE}/admin/login`, { waitUntil: "networkidle" });
  await page.fill("input[type=email]", EMAIL);
  await page.fill("input[type=password]", PASSWORD);
  await Promise.all([
    page.waitForURL((url) => !url.pathname.endsWith("/login"), {
      timeout: 60_000,
    }),
    page.click("button[type=submit]"),
  ]);
  await page.close();
}

const browser = await chromium.launch();
const context = await browser.newContext({
  ...devices["iPhone 13"],
  viewport: { width: 375, height: 812 },
  deviceScaleFactor: 2,
  locale: "th-TH",
});
// The admin's language choice lives in KP_ADMIN_LOCALE, scoped to /admin
// (src/lib/i18n/admin-locale.ts). The storefront's PARAGLIDE_LOCALE is
// never read by the admin.
const host = new URL(BASE).hostname;
await context.addCookies([
  { name: "KP_ADMIN_LOCALE", value: "th", domain: host, path: "/admin" },
]);

const results = {};
let failures = 0;
try {
  await signIn(context);
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
  for (const route of ROUTES) {
    // A fresh tab per screen: long-lived tabs accumulate state.
    const page = await context.newPage();
    const response = await page.goto(BASE + route.path, {
      waitUntil: "networkidle",
      timeout: 90_000,
    });
    const status = response?.status() ?? 0;
    if (status >= 400 || new URL(page.url()).pathname.endsWith("/login")) {
      results[route.name] = {
        path: route.path,
        error: `HTTP ${status} at ${page.url()}`,
      };
      failures++;
      console.log(`✗ ${route.name} (${route.path}): HTTP ${status}`);
      await page.close();
      continue;
    }
    await page.waitForTimeout(300);
    if (route.open === "account") {
      const trigger = page
        .locator("[data-account-menu-trigger]:visible")
        .first();
      if ((await trigger.count()) === 0) {
        results[route.name] = {
          path: route.path,
          error: "no visible account menu trigger",
        };
        failures++;
        console.log(`✗ ${route.name}: no visible [data-account-menu-trigger]`);
        await page.close();
        continue;
      }
      await trigger.click();
      await page.waitForTimeout(400);
    }
    const small = await page.evaluate(measure, MIN);
    results[route.name] = { path: route.path, small };
    if (SHOTS) {
      await page.screenshot({
        path: join(SHOTS, `${route.name}${SUFFIX}.png`),
        fullPage: route.open !== "account",
      });
    }
    failures += small.length;
    console.log(
      `${small.length ? "✗" : "✓"} ${route.name} (${route.path}): ${small.length} under ${MIN}px`,
    );
    for (const s of small)
      console.log(`    ${s.tag} "${s.name}" ${s.w}×${s.h}`);
    await page.close();
  }
} finally {
  await browser.close();
}

if (JSON_OUT) writeFileSync(JSON_OUT, JSON.stringify(results, null, 1) + "\n");

if (failures && !REPORT_ONLY) {
  console.error(
    `\n${failures} control(s) under ${MIN}×${MIN}px at 375px. Grow them on phones ` +
      `(e.g. min-h-11 below md), or mark a control that truly cannot grow with ` +
      `data-touch-exempt="<reason>".`,
  );
  process.exit(1);
}
console.log(
  failures
    ? `\n${failures} under ${MIN}px (report only).`
    : "\nAll measured controls are at least 44×44.",
);
