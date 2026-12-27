#!/usr/bin/env node
/**
 * Admin layout audit: page width, gutters and vertical rhythm on EVERY
 * admin screen.
 *
 * WHY THIS EXISTS
 *
 * "Some admin pages are full width, others have odd padding" is only
 * actionable as numbers. This signs in, walks every +page.svelte under
 * src/routes/(admin)/admin (dynamic segments filled from the fixture that
 * scripts/admin-touch-audit-setup.sh seeds), and records, per viewport:
 *
 *   - the content column's width and its left/right gutter inside <main>;
 *   - where the page title (h1) and the back link sit;
 *   - the gap between the header and the first section, and between
 *     sections;
 *   - horizontal overflow of the document, and tables that scroll
 *     sideways inside the page.
 *
 * The source guard (src/lib/components/admin/page-layout.node.test.ts)
 * keeps pages on the kit's width system; this checks what that renders.
 *
 * USAGE
 *   node scripts/admin-layout-audit.mjs [--base <url>] [--out <dir>]
 *        [--locale th|en] [--routes a,b] [--viewports 375,768,1280,1440,1920]
 *        [--shots] [--prefix layout-before-] [--check]
 *
 * Writes <out>/<prefix>layout-audit.json and <out>/<prefix>layout-audit.md
 * (one table row per screen). With --check it exits non-zero when any
 * shelled screen overflows horizontally, or when screens of the same
 * width at the same viewport disagree on width, gutter or title offset:
 * the "every screen feels the same" property, measured.
 */
import { chromium, devices } from "playwright";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};
const BASE = arg("base", "http://127.0.0.1:4173").replace(/\/$/, "");
const OUT = arg("out", "layout-audit");
const LOCALE = arg("locale", "th");
const ONLY = arg("routes", null)?.split(",");
const SHOTS = process.argv.includes("--shots");
const CHECK = process.argv.includes("--check");
const PREFIX = arg("prefix", "");
const WIDTHS = arg("viewports", "375,768,1280,1440,1920")
  .split(",")
  .map(Number);
const EMAIL = process.env.ADMIN_EMAIL ?? "demo@khaopad.dev";
const PASSWORD = process.env.ADMIN_PASSWORD ?? "KhaoPadDemo!2026";

/**
 * Screens outside the admin shell (no sidebar, no <main> column): the
 * sign-in family. Same list as design-system.node.test.ts.
 */
const UNSHELLED = [
  "login",
  "signup",
  "invite",
  "forgot-password",
  "reset-password",
];

/**
 * Values for dynamic segments, keyed by the route with its segments
 * still in brackets. The seed script provides the shop rows; the rest
 * are created by `--fixture` below when missing.
 */
const PARAMS = {
  "articles/[id]": { id: "seed_article_hello" },
  "articles/[id]/analytics": { id: "seed_article_hello" },
  "articles/[id]/history": { id: "seed_article_hello" },
  "articles/[id]/history/[versionId]": {
    id: "seed_article_hello",
    versionId: "layout_audit_version",
  },
  "content/[collection]": { collection: "layout_audit_team" },
  "content/[collection]/[id]": {
    collection: "layout_audit_team",
    id: "layout_audit_entry",
  },
  "forms/[id]": { id: "layout_audit_form" },
  "pages/[id]": { id: "layout_audit_page" },
  "invite/[token]": { token: "layout-audit-unknown-token" },
  "settings/apps/[kind]": { kind: "tonbab" },
  "settings/apps/[kind]/activity": { kind: "tonbab" },
  "shop/collections/[id]": { id: "seed_coll_carry" },
  "shop/discounts/[id]": { id: "dsc_touch_audit_v2" },
  "shop/discounts/[id]/edit": { id: "seed_disc_welcome10" },
  "shop/orders/[id]": { id: "seed_order_13" },
  "shop/products/[id]": { id: "seed_prod_tote" },
  "shop/products/[id]/analytics": { id: "seed_prod_tote" },
};

const ROUTES_DIR = join(process.cwd(), "src", "routes", "(admin)", "admin");

/** Every admin +page.svelte as [name, path, shelled]. */
function enumerate(dir = ROUTES_DIR, acc = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, e.name);
    if (e.isDirectory()) enumerate(full, acc);
    else if (e.name === "+page.svelte") {
      const route = relative(ROUTES_DIR, dir).split(sep).join("/");
      const params = PARAMS[route] ?? {};
      const path = route.replace(/\[(\w+)\]/g, (_, k) => params[k] ?? `:${k}`);
      if (path.includes(":")) {
        console.warn(`! no fixture value for ${route}; skipped`);
        continue;
      }
      const name =
        route === ""
          ? "index"
          : route.replace(/\[(\w+)\]/g, "$1").replace(/\//g, "_");
      const shelled = !UNSHELLED.some(
        (u) => route === u || route.startsWith(`${u}/`),
      );
      acc.push([name, `/admin${path ? `/${path}` : ""}`, shelled]);
    }
  }
  return acc.sort((a, b) => a[1].localeCompare(b[1]));
}

/** Runs in the page. */
function measure() {
  const r1 = (v) => Math.round(v);
  const main = document.querySelector("main");
  const doc = document.documentElement;
  const overflowPx = Math.max(0, doc.scrollWidth - doc.clientWidth);
  // Widest offenders, so an overflow report names its cause.
  const offenders = [];
  if (overflowPx > 0) {
    for (const el of document.body.querySelectorAll("*")) {
      const r = el.getBoundingClientRect();
      if (r.width && r.right > doc.clientWidth + 1) {
        const cls =
          typeof el.className === "string" ? el.className.slice(0, 60) : "";
        offenders.push(`${el.tagName.toLowerCase()}.${cls} →${r1(r.right)}`);
        if (offenders.length >= 3) break;
      }
    }
  }
  if (!main) return { shelled: false, overflowPx, offenders };
  const m = main.getBoundingClientRect();
  const h1 = main.querySelector("h1");
  const header = h1?.closest("header");
  // The content column is the header's parent: PageShell's box before
  // the width system, the kit Page column after.
  const col = header?.parentElement ?? main.firstElementChild ?? main;
  const cs = getComputedStyle(col);
  const cr = col.getBoundingClientRect();
  const left = cr.left + parseFloat(cs.paddingLeft);
  const right = cr.right - parseFloat(cs.paddingRight);
  const top = cr.top + parseFloat(cs.paddingTop);
  const back = header?.querySelector("a[href][aria-label] svg")?.closest("a");
  const crumbs = header?.querySelector("nav ol");
  const kids = [...col.children].filter((k) => {
    const s = getComputedStyle(k);
    const r = k.getBoundingClientRect();
    return (
      s.display !== "none" &&
      s.position !== "fixed" &&
      s.position !== "absolute" &&
      r.height > 1
    );
  });
  const gaps = [];
  for (let i = 1; i < kids.length; i++) {
    gaps.push(
      r1(
        kids[i].getBoundingClientRect().top -
          kids[i - 1].getBoundingClientRect().bottom,
      ),
    );
  }
  // Card → card: top-level cards (bordered, rounded boxes not inside
  // another card), each paired with the nearest card below it that
  // shares its column. Same card test as admin-design-audit.mjs.
  const isCard = (el) => {
    const s = getComputedStyle(el);
    return (
      s.display !== "none" &&
      parseFloat(s.borderTopWidth) > 0 &&
      parseFloat(s.borderTopLeftRadius) >= 6 &&
      (parseFloat(s.paddingTop) >= 8 || el.tagName === "SECTION") &&
      el.getBoundingClientRect().width > 200 &&
      !el.matches("input, select, textarea, button, a, label")
    );
  };
  const cards = [
    ...col.querySelectorAll("section, div, article, details, form, fieldset"),
  ]
    .filter((el) => isCard(el))
    .filter((el) => {
      let p = el.parentElement;
      while (p && p !== col) {
        if (isCard(p)) return false;
        p = p.parentElement;
      }
      return true;
    })
    .map((el) => el.getBoundingClientRect());
  const cardGaps = [];
  for (const a of cards) {
    const below = cards
      .filter(
        (b) =>
          b !== a &&
          b.top >= a.bottom - 1 &&
          b.left < a.right - 8 &&
          b.right > a.left + 8,
      )
      .sort((x, y) => x.top - y.top)[0];
    if (below) cardGaps.push(r1(below.top - a.bottom));
  }
  // Tables and grids that scroll sideways inside the page (an
  // overflow-x container wider inside than out): content the user cannot
  // see without scrolling, e.g. a cut-off column.
  const clipped = [];
  for (const el of col.querySelectorAll("*")) {
    const s = getComputedStyle(el);
    if (
      (s.overflowX === "auto" || s.overflowX === "scroll") &&
      el.clientWidth > 0 &&
      el.scrollWidth - el.clientWidth > 1 &&
      el.querySelector("table, input, [role=grid]")
    ) {
      const label =
        el.querySelector("caption")?.textContent?.trim() ||
        (el.querySelector("table") ? "table" : el.tagName.toLowerCase());
      clipped.push(`${label} +${r1(el.scrollWidth - el.clientWidth)}`);
    }
  }
  return {
    shelled: true,
    widthTag: col.closest("[data-admin-page]")?.dataset.adminPage ?? null,
    mainW: r1(m.width),
    contentW: r1(right - left),
    gutterL: r1(left - m.left),
    gutterR: r1(m.right - right),
    padTop: r1(top - m.top),
    headerTop: header ? r1(header.getBoundingClientRect().top - m.top) : null,
    h1Top: h1 ? r1(h1.getBoundingClientRect().top - m.top) : null,
    h1Left: h1 ? r1(h1.getBoundingClientRect().left - m.left) : null,
    backLeft: back ? r1(back.getBoundingClientRect().left - m.left) : null,
    backTop: back ? r1(back.getBoundingClientRect().top - m.top) : null,
    crumbs: Boolean(crumbs),
    headerGap: gaps.length ? gaps[0] : null,
    sectionGaps: [...new Set(gaps.slice(1))].sort((a, b) => a - b),
    cardGaps: [...new Set(cardGaps)].sort((a, b) => a - b),
    overflowPx,
    offenders,
    clipped,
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

function viewport(w) {
  if (w <= 480)
    return {
      ...devices["iPhone 13"],
      viewport: { width: w, height: 812 },
      deviceScaleFactor: 2,
    };
  return {
    viewport: { width: w, height: w >= 1900 ? 1080 : w >= 1400 ? 900 : 1024 },
    deviceScaleFactor: 1,
  };
}

const ROUTES = enumerate().filter(([name]) => !ONLY || ONLY.includes(name));
mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch();
const raw = {};
try {
  for (const w of WIDTHS) {
    const context = await browser.newContext({
      ...viewport(w),
      locale: LOCALE === "th" ? "th-TH" : "en-US",
    });
    await context.addCookies([
      {
        name: "KP_ADMIN_LOCALE",
        value: LOCALE,
        domain: new URL(BASE).hostname,
        path: "/admin",
      },
    ]);
    await signIn(context);
    for (const [name, path, shelled] of ROUTES) {
      if (!shelled) continue; // signed in, these redirect away
      const page = await context.newPage();
      const res = await page
        .goto(BASE + path, { waitUntil: "networkidle", timeout: 90_000 })
        .catch(() => null);
      const status = res?.status() ?? 0;
      await page.waitForTimeout(200);
      const data = await page.evaluate(measure);
      raw[`${name}@${w}`] = { name, path, w, status, ...data };
      if (SHOTS) {
        await page.screenshot({
          path: join(OUT, `${PREFIX}${name}-${w}.png`),
          fullPage: w === 375 || w === 1440,
        });
      }
      console.log(
        `${status < 400 ? "✓" : "✗"} ${w} ${path} ${status} w=${data.contentW} g=${data.gutterL}/${data.gutterR} h1=${data.h1Top} of=${data.overflowPx}`,
      );
      await page.close();
    }
    await context.close();
  }
} finally {
  await browser.close();
}

// ---- Report ---------------------------------------------------------------

const rows = Object.values(raw);
const fmt = (v) => (v === null || v === undefined ? "–" : String(v));
const lines = [];
lines.push(
  `| Screen | Width tag | ${WIDTHS.map((w) => `${w}: content / gutter L·R / header top / h1 top`).join(" | ")} | header→content (1440) | card→card (1440) | back link x,y (1440) | overflow |`,
);
lines.push(`|${" --- |".repeat(WIDTHS.length + 6)}`);
for (const [name, path, shelled] of ROUTES) {
  if (!shelled) continue;
  const by = Object.fromEntries(
    WIDTHS.map((w) => [w, raw[`${name}@${w}`]]).filter(([, v]) => v),
  );
  const d = by[1440] ?? Object.values(by)[0];
  if (!d) continue;
  const of = [
    ...WIDTHS.filter((w) => by[w]?.overflowPx > 0).map(
      (w) => `${w}:+${by[w].overflowPx}`,
    ),
    ...WIDTHS.filter((w) => by[w]?.clipped?.length).map(
      (w) => `${w}: ${by[w].clipped.join(", ")} (inner scroll)`,
    ),
  ].join(" ");
  lines.push(
    `| \`${path}\`${d.status >= 400 ? ` (HTTP ${d.status})` : ""} | ${fmt(d.widthTag)} | ${WIDTHS.map(
      (w) =>
        by[w]
          ? `${fmt(by[w].contentW)} / ${fmt(by[w].gutterL)}·${fmt(by[w].gutterR)} / ${fmt(by[w].headerTop)} / ${fmt(by[w].h1Top)}`
          : "–",
    ).join(
      " | ",
    )} | ${fmt(d.headerGap)} | ${d.cardGaps?.join(", ") || "–"} | ${d.backLeft === null ? "–" : `${d.backLeft},${d.backTop}`}${d.crumbs ? " +crumbs" : ""} | ${of || "none"} |`,
  );
}

/** Spread per viewport: distinct widths and gutters across screens. */
const spread = {};
for (const w of WIDTHS) {
  const at = rows.filter((r) => r.w === w && r.shelled && r.status < 400);
  const distinct = (k) =>
    [...new Set(at.map((r) => r[k]).filter((v) => v !== null))].sort(
      (a, b) => a - b,
    );
  spread[w] = {
    screens: at.length,
    contentW: distinct("contentW"),
    gutterL: distinct("gutterL"),
    gutterR: distinct("gutterR"),
    headerTop: distinct("headerTop"),
    h1Top: distinct("h1Top"),
    headerGap: distinct("headerGap"),
    cardGaps: [...new Set(at.flatMap((r) => r.cardGaps ?? []))].sort(
      (a, b) => a - b,
    ),
    overflow: at.filter((r) => r.overflowPx > 0).map((r) => r.path),
  };
}

const summary = [];
summary.push(
  "| Viewport | Screens | Content widths | Left gutters | Right gutters | Header top | h1 top | Header→content | Card→card | Overflowing |",
);
summary.push("| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |");
for (const w of WIDTHS) {
  const s = spread[w];
  summary.push(
    `| ${w} | ${s.screens} | ${s.contentW.join(", ")} | ${s.gutterL.join(", ")} | ${s.gutterR.join(", ")} | ${s.headerTop.join(", ")} | ${s.h1Top.join(", ")} | ${s.headerGap.join(", ")} | ${s.cardGaps.join(", ")} | ${s.overflow.length ? s.overflow.join(", ") : "none"} |`,
  );
}

writeFileSync(
  join(OUT, `${PREFIX}layout-audit.json`),
  JSON.stringify({ spread, raw }, null, 1),
);
writeFileSync(
  join(OUT, `${PREFIX}layout-audit.md`),
  `## Spread\n\n${summary.join("\n")}\n\n## Per screen\n\n${lines.join("\n")}\n`,
);
console.log(
  `\n${summary.join("\n")}\n\nWrote ${join(OUT, `${PREFIX}layout-audit.md`)}`,
);

if (CHECK) {
  const problems = [];
  for (const r of rows) {
    if (!r.shelled || r.status >= 400) continue;
    if (r.overflowPx > 0)
      problems.push(
        `${r.path} @${r.w}: ${r.overflowPx}px horizontal overflow (${r.offenders.join("; ")})`,
      );
    if (!r.widthTag)
      problems.push(`${r.path} @${r.w}: not rendered through the kit Page`);
    // From 1280 up a table must fit its card: no hidden columns.
    if (r.w >= 1280 && r.clipped?.length)
      problems.push(
        `${r.path} @${r.w}: content scrolls sideways inside the page (${r.clipped.join("; ")})`,
      );
  }
  // Every screen starts its header at the same offset, and screens of
  // one width share one content width and one gutter at each viewport.
  // (The h1 itself sits lower under breadcrumbs, by design.)
  for (const w of WIDTHS) {
    const at = rows.filter((r) => r.w === w && r.widthTag && r.status < 400);
    const tops = new Set(at.map((r) => r.headerTop));
    if (tops.size > 1)
      problems.push(
        `@${w}: the page header starts at different offsets: ${[...tops].join(", ")}`,
      );
    for (const tag of new Set(at.map((r) => r.widthTag))) {
      const same = at.filter((r) => r.widthTag === tag);
      for (const k of ["contentW", "gutterL", "gutterR", "headerGap"]) {
        const vals = new Set(same.map((r) => r[k]));
        if (vals.size > 1)
          problems.push(
            `@${w}: "${tag}" screens differ in ${k}: ${[...vals].join(", ")} (${same
              .filter((r) => r[k] !== same[0][k])
              .map((r) => r.path)
              .slice(0, 4)
              .join(", ")})`,
          );
      }
    }
  }
  if (problems.length) {
    console.error(
      `\n${problems.length} layout problem(s):\n- ${problems.join("\n- ")}`,
    );
    process.exit(1);
  }
  console.log("\nLayout check passed.");
}
