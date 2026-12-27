#!/usr/bin/env node
/**
 * Admin design audit: measures type, spacing and control sizes per role.
 *
 * WHY THIS EXISTS
 *
 * "Text comes in many sizes" is only actionable as numbers. This signs in,
 * opens admin screens at phone (375×812) and desktop (1440×900) width, and
 * records the computed font-size, line-height, weight and colour of every
 * text element by role (page title, card title, label, help, table cell…),
 * plus the height, padding and border of every control. It then reports the
 * distinct values per role, so a design change can be judged by how many
 * values it removes. It is a report, not a gate: the gate is the source
 * guard in src/lib/components/admin/kit/kit-guard.node.test.ts.
 *
 * USAGE
 *   node scripts/admin-design-audit.mjs [--base <url>] [--out <dir>]
 *        [--locale th|en] [--routes name,name] [--shots] [--annotate]
 *
 * Writes <out>/design-audit.json (raw samples and per-role summary) and,
 * with --shots, full-page screenshots. --annotate draws a size tag
 * ("14/500") over every text element and an outline over every control,
 * so a screenshot shows the drift at a glance. Same sign-in and fixture
 * as scripts/admin-touch-audit.mjs.
 */
import { chromium, devices } from "playwright";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};
const BASE = arg("base", "http://127.0.0.1:4173").replace(/\/$/, "");
const OUT = arg("out", "design-audit");
const LOCALE = arg("locale", "th");
const ONLY = arg("routes", null)?.split(",");
const SHOTS = process.argv.includes("--shots");
const ANNOTATE = process.argv.includes("--annotate");
const PREFIX = arg("prefix", "");
const EMAIL = process.env.ADMIN_EMAIL ?? "demo@khaopad.dev";
const PASSWORD = process.env.ADMIN_PASSWORD ?? "KhaoPadDemo!2026";

const ROUTES = [
  ["dashboard", "/admin/dashboard"],
  ["orders", "/admin/shop/orders"],
  ["order-detail", "/admin/shop/orders/seed_order_13"],
  ["products", "/admin/shop/products"],
  ["product-editor", "/admin/shop/products/seed_prod_tote"],
  ["product-new", "/admin/shop/products/new"],
  ["collections", "/admin/shop/collections"],
  ["collection-detail", "/admin/shop/collections/seed_coll_new"],
  ["discounts", "/admin/shop/discounts"],
  ["payments", "/admin/shop/payments"],
  ["slips", "/admin/shop/payments/slips"],
  ["articles", "/admin/articles"],
  ["article-editor", "/admin/articles/seed_article_hello"],
  ["pages", "/admin/pages"],
  ["media", "/admin/media"],
  ["categories", "/admin/categories"],
  ["comments", "/admin/comments"],
  ["reviews", "/admin/reviews"],
  ["subscribers", "/admin/subscribers"],
  ["forms", "/admin/forms"],
  ["navigation", "/admin/navigation"],
  ["redirects", "/admin/redirects"],
  ["reports", "/admin/reports"],
  ["analytics", "/admin/analytics"],
  ["users", "/admin/users"],
  ["profile", "/admin/profile"],
  ["settings", "/admin/settings"],
  ["settings-seo", "/admin/settings/seo"],
  ["settings-apps", "/admin/settings/apps"],
  ["settings-pixels", "/admin/settings/pixels"],
  ["settings-updates", "/admin/settings/updates"],
  ["api-keys", "/admin/api-keys"],
  ["webhooks", "/admin/webhooks"],
  ["audit", "/admin/audit"],
  ["kit", "/admin/kit"],
].filter(([name]) => !ONLY || ONLY.includes(name));

/** Runs in the page: classifies and measures. */
function measure(annotate) {
  const main = document.querySelector("main") ?? document.body;
  const px = (v) => Math.round(parseFloat(v) * 10) / 10;
  const visible = (el) => {
    const s = getComputedStyle(el);
    if (s.display === "none" || s.visibility === "hidden" || +s.opacity === 0)
      return false;
    const r = el.getBoundingClientRect();
    return r.width > 1 && r.height > 1;
  };
  const ownText = (el) =>
    [...el.childNodes]
      .filter((n) => n.nodeType === 3)
      .map((n) => n.textContent)
      .join("")
      .replace(/\s+/g, " ")
      .trim();
  const cls = (el) =>
    typeof el.className === "string"
      ? el.className
      : (el.className?.baseVal ?? "");
  const describedIds = new Set(
    [...document.querySelectorAll("[aria-describedby]")].flatMap((e) =>
      e.getAttribute("aria-describedby").split(/\s+/),
    ),
  );
  const mutedRef = (() => {
    const p = document.createElement("p");
    p.className = "text-muted-foreground";
    main.appendChild(p);
    const c = getComputedStyle(p).color;
    p.remove();
    return c;
  })();

  function role(el) {
    if (el.closest("h1")) return "page-title";
    if (el.closest("h2")) return "card-title";
    if (el.closest("h3, h4, h5, h6, legend")) return "section-title";
    if (el.closest("th, [role=columnheader]")) return "table-header";
    if (el.closest("button, [role=button], [role=tab], [data-slot=button]"))
      return "button";
    const a = el.closest("a");
    if (a && /\b(bg-primary|border-input|h-9|h-11|h-8)\b/.test(cls(a)))
      return "button";
    const badge = el.closest("span, div");
    if (
      badge &&
      /rounded-full|rounded-md/.test(cls(badge)) &&
      /\bpx-[12](\.5)?\b/.test(cls(badge)) &&
      /\btext-xs\b|text-\[1[01]px\]/.test(cls(badge))
    )
      return "badge";
    const label = el.closest("label");
    if (label) {
      return label.querySelector("input[type=checkbox], input[type=radio]")
        ? "toggle-label"
        : "label";
    }
    if (el.closest("dt")) return "dl-term";
    if (el.closest("dd")) return "dl-value";
    if (el.closest("td, [role=cell]")) return "table-cell";
    const c = getComputedStyle(el).color;
    const withId = el.closest("[id]");
    if (el.closest("[role=alert]") || /destructive|critical-text/.test(cls(el)))
      return "error";
    if (withId && describedIds.has(withId.id)) return "help";
    if (a) return "link";
    if (c === mutedRef) {
      // A muted line right under a heading describes the card.
      const prev =
        el.previousElementSibling ?? el.parentElement?.previousElementSibling;
      if (prev && /^H[1-6]$/.test(prev.tagName)) return "description";
      if (el.closest("li, [role=row]")) return "list-meta";
      return "muted";
    }
    if (el.closest("li")) return "list-text";
    return "body";
  }

  const text = [];
  for (const el of main.querySelectorAll("*")) {
    if (["SCRIPT", "STYLE", "SVG", "PATH", "svg", "path"].includes(el.tagName))
      continue;
    const t = ownText(el);
    if (!t || !visible(el)) continue;
    if (el.closest("[aria-hidden=true], .sr-only, [inert]")) continue;
    const s = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    text.push({
      role: role(el),
      tag: el.tagName.toLowerCase(),
      text: t.slice(0, 40),
      size: px(s.fontSize),
      lh: s.lineHeight === "normal" ? "normal" : px(s.lineHeight),
      weight: +s.fontWeight,
      color: s.color,
      x: Math.round(r.left + scrollX),
      y: Math.round(r.top + scrollY),
    });
  }

  const controls = [];
  const ctrlSel = [
    "input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=file])",
    "select",
    "textarea",
    "button",
    "a[data-slot=button]",
  ].join(",");
  for (const el of main.querySelectorAll(ctrlSel)) {
    if (!visible(el) || el.closest("[aria-hidden=true], [inert]")) continue;
    const s = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    if (r.width < 8 || r.height < 8) continue;
    let kind = el.tagName.toLowerCase();
    if (kind === "input") kind = `input`;
    if (kind === "button" || kind === "a") {
      kind = /bg-primary/.test(cls(el))
        ? "button-primary"
        : /border/.test(cls(el))
          ? "button-outline"
          : "button-plain";
    }
    controls.push({
      kind,
      type: el.getAttribute("type") ?? "",
      h: Math.round(r.height),
      w: Math.round(r.width),
      size: px(s.fontSize),
      padX: px(s.paddingLeft),
      border: px(s.borderTopWidth),
      borderColor: s.borderTopColor,
      radius: px(s.borderTopLeftRadius),
      submit:
        el.matches("button[type=submit], button:not([type])") && !!el.form,
      label: (el.innerText || el.getAttribute("aria-label") || el.name || "")
        .trim()
        .slice(0, 30),
      x: Math.round(r.left + scrollX),
      y: Math.round(r.top + scrollY),
    });
  }

  // Toggle rows and list rows.
  const rows = [];
  for (const el of main.querySelectorAll("label")) {
    if (!el.querySelector("input[type=checkbox], input[type=radio]")) continue;
    if (!visible(el)) continue;
    rows.push({
      kind: "toggle-row",
      h: Math.round(el.getBoundingClientRect().height),
    });
  }
  for (const el of main.querySelectorAll("tbody tr, ul > li, ol > li")) {
    if (!visible(el) || el.closest("nav")) continue;
    rows.push({
      kind: "list-row",
      h: Math.round(el.getBoundingClientRect().height),
    });
  }

  // Label → control → help gaps (a field's vertical rhythm).
  const gaps = [];
  for (const label of main.querySelectorAll("label[for]")) {
    const ctl = document.getElementById(label.htmlFor);
    if (!ctl || !visible(label) || !visible(ctl)) continue;
    if (ctl.matches("input[type=checkbox], input[type=radio]")) continue;
    const lr = label.getBoundingClientRect();
    const cr = ctl.getBoundingClientRect();
    const g = { labelToControl: Math.round(cr.top - lr.bottom) };
    const ids = (ctl.getAttribute("aria-describedby") ?? "").split(/\s+/);
    const help = ids
      .map((i) => document.getElementById(i))
      .find((h) => h && visible(h));
    if (help)
      g.controlToHelp = Math.round(
        help.getBoundingClientRect().top - cr.bottom,
      );
    if (Math.abs(g.labelToControl) < 40) gaps.push(g);
  }

  // Cards: bordered, rounded boxes with padding; nesting depth.
  const isCard = (el) => {
    const s = getComputedStyle(el);
    return (
      parseFloat(s.borderTopWidth) > 0 &&
      parseFloat(s.borderTopLeftRadius) >= 6 &&
      (parseFloat(s.paddingTop) >= 8 || el.tagName === "SECTION") &&
      el.getBoundingClientRect().width > 200 &&
      !el.matches("input, select, textarea, button, a, label")
    );
  };
  let maxDepth = 0;
  let cards = 0;
  const cardPads = [];
  for (const el of main.querySelectorAll(
    "section, div, article, details, form, fieldset",
  )) {
    if (!visible(el) || !isCard(el)) continue;
    cards++;
    let d = 1;
    let p = el.parentElement;
    while (p && p !== main) {
      if (isCard(p)) d++;
      p = p.parentElement;
    }
    maxDepth = Math.max(maxDepth, d);
    const s = getComputedStyle(el);
    cardPads.push(px(s.paddingLeft));
  }

  const forms = [...main.querySelectorAll("form")].filter(visible).length;
  const submitButtons = controls.filter(
    (c) => c.submit && c.kind === "button-primary",
  ).length;

  if (annotate) {
    const colors = {
      "page-title": "#7c3aed",
      "card-title": "#2563eb",
      "section-title": "#0891b2",
      label: "#16a34a",
      "toggle-label": "#ea580c",
      help: "#a16207",
      description: "#be185d",
      body: "#475569",
      muted: "#64748b",
      error: "#dc2626",
    };
    const layer = document.createElement("div");
    layer.style.cssText =
      "position:absolute;left:0;top:0;width:100%;pointer-events:none;z-index:99999";
    document.body.appendChild(layer);
    for (const t of text) {
      const c = colors[t.role];
      if (!c) continue;
      const tag = document.createElement("div");
      tag.textContent = `${t.size}/${t.weight}`;
      tag.style.cssText = `position:absolute;left:${Math.max(0, t.x - 2)}px;top:${t.y - 11}px;font:600 9px/10px ui-monospace,monospace;background:${c};color:#fff;padding:0 2px;border-radius:2px;white-space:nowrap`;
      layer.appendChild(tag);
    }
    for (const c of controls) {
      const box = document.createElement("div");
      box.style.cssText = `position:absolute;left:${c.x}px;top:${c.y}px;width:${c.w}px;height:${c.h}px;outline:2px dashed ${c.kind === "button-primary" ? "#dc2626" : "#0ea5e9"};`;
      const tag = document.createElement("div");
      tag.textContent = `h${c.h}${c.kind.startsWith("input") || c.kind === "select" ? ` w${c.w}` : ""}`;
      tag.style.cssText = `position:absolute;right:0;bottom:-11px;font:600 9px/10px ui-monospace,monospace;background:#0ea5e9;color:#fff;padding:0 2px`;
      box.appendChild(tag);
      layer.appendChild(box);
    }
  }

  return {
    text,
    controls,
    rows,
    gaps,
    cards,
    maxCardDepth: maxDepth,
    cardPads: [...new Set(cardPads)].sort((a, b) => a - b),
    forms,
    submitButtons,
    docHeight: document.documentElement.scrollHeight,
  };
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

const VIEWPORTS = {
  phone: {
    ...devices["iPhone 13"],
    viewport: { width: 375, height: 812 },
    deviceScaleFactor: 2,
  },
  desktop: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 },
};

mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch();
const raw = {};
try {
  for (const [vp, opts] of Object.entries(VIEWPORTS)) {
    const context = await browser.newContext({
      ...opts,
      locale: LOCALE === "th" ? "th-TH" : "en-US",
    });
    // The admin's own language cookie (src/lib/i18n/admin-locale.ts); the
    // storefront's PARAGLIDE_LOCALE does not change the admin.
    await context.addCookies([
      {
        name: "KP_ADMIN_LOCALE",
        value: LOCALE,
        domain: new URL(BASE).hostname,
        path: "/admin",
      },
    ]);
    await signIn(context);
    for (const [name, path] of ROUTES) {
      const page = await context.newPage();
      const res = await page
        .goto(BASE + path, { waitUntil: "networkidle", timeout: 90_000 })
        .catch(() => null);
      const status = res?.status() ?? 0;
      if (status >= 400 || !res) {
        console.log(`✗ ${vp} ${name}: HTTP ${status}`);
        await page.close();
        continue;
      }
      await page.waitForTimeout(250);
      const data = await page.evaluate(measure, ANNOTATE);
      raw[`${name}@${vp}`] = { path, ...data };
      if (SHOTS) {
        await page.screenshot({
          path: join(
            OUT,
            `${PREFIX}${name}-${LOCALE}-${vp}${ANNOTATE ? "-marked" : ""}.png`,
          ),
          fullPage: true,
        });
      }
      console.log(
        `✓ ${vp} ${name}: ${data.text.length} text, ${data.controls.length} controls`,
      );
      await page.close();
    }
    await context.close();
  }
} finally {
  await browser.close();
}

/** Distinct values with counts, most used first. */
function distinct(values) {
  const m = new Map();
  for (const v of values) m.set(v, (m.get(v) ?? 0) + 1);
  return [...m.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([v, n]) => ({ v, n }));
}

const summary = {};
for (const vp of Object.keys(VIEWPORTS)) {
  const entries = Object.entries(raw).filter(([k]) => k.endsWith(`@${vp}`));
  const text = entries.flatMap(([, d]) => d.text);
  const controls = entries.flatMap(([, d]) => d.controls);
  const rows = entries.flatMap(([, d]) => d.rows);
  const roles = {};
  for (const r of [...new Set(text.map((t) => t.role))].sort()) {
    const t = text.filter((x) => x.role === r);
    roles[r] = {
      samples: t.length,
      size: distinct(t.map((x) => x.size)),
      lineHeight: distinct(t.map((x) => x.lh)),
      weight: distinct(t.map((x) => x.weight)),
      color: distinct(t.map((x) => x.color)),
    };
  }
  const kinds = {};
  for (const k of [...new Set(controls.map((c) => c.kind))].sort()) {
    const c = controls.filter((x) => x.kind === k);
    kinds[k] = {
      samples: c.length,
      height: distinct(c.map((x) => x.h)),
      size: distinct(c.map((x) => x.size)),
      padX: distinct(c.map((x) => x.padX)),
      radius: distinct(c.map((x) => x.radius)),
      ...(k === "input" ? { width: distinct(c.map((x) => x.w)) } : {}),
    };
  }
  const rowKinds = {};
  for (const k of ["toggle-row", "list-row"]) {
    rowKinds[k] = distinct(rows.filter((r) => r.kind === k).map((r) => r.h));
  }
  const gaps = entries.flatMap(([, d]) => d.gaps);
  summary[vp] = {
    screens: entries.length,
    allTextSizes: distinct(text.map((t) => t.size)),
    roles,
    controls: kinds,
    rows: rowKinds,
    labelToControl: distinct(gaps.map((g) => g.labelToControl)),
    controlToHelp: distinct(
      gaps
        .filter((g) => g.controlToHelp !== undefined)
        .map((g) => g.controlToHelp),
    ),
    perScreen: Object.fromEntries(
      entries.map(([k, d]) => [
        k.split("@")[0],
        {
          textSizes: [...new Set(d.text.map((t) => t.size))].sort(
            (a, b) => a - b,
          ),
          labelSizes: [
            ...new Set(
              d.text
                .filter((t) => t.role === "label" || t.role === "toggle-label")
                .map((t) => t.size),
            ),
          ],
          forms: d.forms,
          primarySubmits: d.submitButtons,
          cards: d.cards,
          maxCardDepth: d.maxCardDepth,
          cardPads: d.cardPads,
          inputHeights: [
            ...new Set(
              d.controls.filter((c) => c.kind === "input").map((c) => c.h),
            ),
          ],
          inputWidths: [
            ...new Set(
              d.controls.filter((c) => c.kind === "input").map((c) => c.w),
            ),
          ],
          docHeight: d.docHeight,
        },
      ]),
    ),
  };
}

writeFileSync(
  join(OUT, `${PREFIX}design-audit-${LOCALE}.json`),
  JSON.stringify({ summary, raw }, null, 1),
);
console.log(`\nWrote ${join(OUT, `${PREFIX}design-audit-${LOCALE}.json`)}`);
