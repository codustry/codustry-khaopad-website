/**
 * Consent-gated marketing pixels: a small first-party loader for GA4,
 * Meta Pixel, TikTok Pixel and LINE Tag (no tag manager).
 *
 * Client-safe. Nothing loads, and no request leaves the browser, until
 * the visitor's own consent cookie grants the purpose a destination
 * needs:
 *
 *  - GA4 (measurement)               → `analytics`
 *  - Meta, TikTok, LINE (advertising) → `marketing`
 *
 * Events posted before the visitor's existing cookie has been read
 * (a page's own onMount runs before the layout applies consent) are
 * held for that first check only: they go to destinations the cookie
 * ALREADY allows, and are dropped otherwise. After that, an event with
 * no loaded destination is dropped, never queued, so nothing from
 * before a new opt-in is sent after it.
 * After a withdrawal in the same page, events stop at once (the scripts
 * themselves go on the next page load) and GA4 consent mode is set to
 * denied.
 *
 * Standard events carry an `eventId`. The purchase id is derived from
 * the order number (`purchaseEventId`), so the browser pixel and the
 * server-side conversion (`$lib/server/marketing/conversions`) share it
 * and the ad platforms count the purchase once.
 */

export type PixelDestination = "ga4" | "meta" | "tiktok" | "line";

export interface PixelConfig {
  ga4?: string | null;
  meta?: string | null;
  tiktok?: string | null;
  line?: string | null;
}

export interface PixelConsent {
  analytics: boolean;
  marketing: boolean;
}

/** Which consent purpose each destination needs. */
export const DESTINATION_PURPOSE: Record<PixelDestination, keyof PixelConsent> =
  {
    ga4: "analytics",
    meta: "marketing",
    tiktok: "marketing",
    line: "marketing",
  };

const ID_PATTERNS: Record<PixelDestination, RegExp> = {
  ga4: /^G-[A-Z0-9]{4,20}$/,
  meta: /^\d{5,20}$/,
  tiktok: /^[A-Z0-9]{10,30}$/,
  line: /^[A-Za-z0-9-]{8,64}$/,
};

/** Validate one id; anything else is treated as "not configured". */
export function validPixelId(
  dest: PixelDestination,
  raw: unknown,
): string | null {
  // Settings rows are JSON-parsed on read, so an all-digit id (Meta)
  // comes back as a number.
  if (typeof raw === "number" && Number.isSafeInteger(raw)) raw = String(raw);
  if (typeof raw !== "string") return null;
  const v = raw.trim();
  return ID_PATTERNS[dest].test(v) ? v : null;
}

/** Site settings → validated config (keys `pixelGa4Id` etc.). */
export function pixelConfigFromSettings(
  s: Record<string, unknown> | null | undefined,
): PixelConfig {
  return {
    ga4: validPixelId("ga4", s?.pixelGa4Id),
    meta: validPixelId("meta", s?.pixelMetaId),
    tiktok: validPixelId("tiktok", s?.pixelTiktokId),
    line: validPixelId("line", s?.pixelLineTagId),
  };
}

export function hasAnyPixel(c: PixelConfig): boolean {
  return !!(c.ga4 || c.meta || c.tiktok || c.line);
}

/** Script URL each destination loads. */
export const PIXEL_SCRIPT_SRC = {
  ga4: (id: string) =>
    `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(id)}`,
  meta: () => "https://connect.facebook.net/en_US/fbevents.js",
  tiktok: (id: string) =>
    `https://analytics.tiktok.com/i18n/pixel/events.js?sdkid=${encodeURIComponent(id)}&lib=ttq`,
  line: () => "https://d.line-scdn.net/n/line_tag/public/release/v1/lt.js",
} as const;

/** Shared purchase event id: identical in the browser and on the server. */
export function purchaseEventId(orderNumber: string): string {
  return `purchase-${orderNumber}`;
}

export function newEventId(): string {
  const c = (globalThis as { crypto?: Crypto }).crypto;
  if (c?.randomUUID) return c.randomUUID();
  return `e${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}

// ─── Events ─────────────────────────────────────────────────

export type PixelEventName =
  "page_view" | "view_item" | "add_to_cart" | "begin_checkout" | "purchase";

export interface PixelItem {
  id: string;
  name?: string;
  /** Unit price in major units (baht). */
  price: number;
  quantity: number;
}

export interface CommercePayload {
  /** Total in major units (baht). */
  value: number;
  currency: string;
  items: PixelItem[];
  /** Order number, purchase only. */
  transactionId?: string;
}

export type PixelEventPayload = CommercePayload | Record<string, never>;

/**
 * The item id ad platforms see for a variant: its SKU when it has one,
 * else the variant id. Every product feed (`feeds/catalog.ts`) uses the
 * same rule for the catalog item id, and pixels / server conversions
 * must send the same value in `content_ids` / `item_id`, or catalog ads
 * and dynamic remarketing cannot match an event to a catalog item.
 */
export function catalogItemId(variant: {
  sku?: string | null;
  id: string;
}): string {
  const sku = variant.sku?.trim();
  return sku ? sku : variant.id;
}

/** Satang → baht, rounded to 2 dp. */
export function satangToMajor(satang: number): number {
  return Math.round(satang) / 100;
}

// ─── Host abstraction (testable in node) ────────────────────

export interface PixelScript {
  async: boolean;
  src: string;
  id: string;
}

export interface PixelHost {
  document: {
    getElementById(id: string): unknown;
    createElement(tag: "script"): PixelScript;
    head: { appendChild(node: unknown): unknown };
  };
  /** The global object the vendor libraries read (window). */
  window: Record<string, unknown>;
}

type Fn = (...args: unknown[]) => void;

interface PixelState {
  /** True once the visitor's cookie has been applied on this page. */
  initialized: boolean;
  /** Events posted before that, replayed once and then discarded. */
  pending: Array<[PixelEventName, PixelEventPayload, string]>;
  loaded: Set<PixelDestination>;
  config: PixelConfig;
  consent: PixelConsent;
}

const STATE_KEY = "__khaopadPixels";

function state(host: PixelHost): PixelState {
  const w = host.window;
  let s = w[STATE_KEY] as PixelState | undefined;
  if (!s) {
    s = {
      initialized: false,
      pending: [],
      loaded: new Set(),
      config: {},
      consent: { analytics: false, marketing: false },
    };
    w[STATE_KEY] = s;
  }
  return s;
}

function inject(host: PixelHost, id: string, src: string): void {
  if (host.document.getElementById(id)) return;
  const el = host.document.createElement("script");
  el.id = id;
  el.async = true;
  el.src = src;
  host.document.head.appendChild(el);
}

function installGa4(host: PixelHost, id: string, consent: PixelConsent) {
  const w = host.window;
  const dl = (w.dataLayer as unknown[] | undefined) ?? [];
  w.dataLayer = dl;
  if (typeof w.gtag !== "function") {
    // gtag.js reads the `arguments` objects the official stub pushes.
    w.gtag = function gtag() {
      // eslint-disable-next-line prefer-rest-params
      dl.push(arguments);
    };
  }
  const gtag = w.gtag as Fn;
  gtag("consent", "default", consentMode(consent));
  gtag("js", new Date());
  // Page views are sent explicitly (SPA navigation), not by config.
  gtag("config", id, { send_page_view: false });
  inject(host, "kp-px-ga4", PIXEL_SCRIPT_SRC.ga4(id));
}

function consentMode(c: PixelConsent) {
  const ads = c.marketing ? "granted" : "denied";
  return {
    analytics_storage: c.analytics ? "granted" : "denied",
    ad_storage: ads,
    ad_user_data: ads,
    ad_personalization: ads,
  };
}

function installMeta(host: PixelHost, id: string) {
  const w = host.window;
  if (typeof w.fbq !== "function") {
    // The official stub: queue calls until fbevents.js takes over.
    const fbq = function (...args: unknown[]) {
      const self = fbq as unknown as {
        callMethod?: Fn;
        queue: unknown[];
      };
      if (self.callMethod) self.callMethod(...args);
      else self.queue.push(args);
    } as unknown as Fn & Record<string, unknown>;
    fbq.push = fbq;
    fbq.loaded = true;
    fbq.version = "2.0";
    fbq.queue = [];
    w.fbq = fbq;
    if (!w._fbq) w._fbq = fbq;
  }
  (w.fbq as Fn)("init", id);
  inject(host, "kp-px-meta", PIXEL_SCRIPT_SRC.meta());
}

const TTQ_METHODS = [
  "page",
  "track",
  "identify",
  "instances",
  "debug",
  "on",
  "off",
  "once",
  "ready",
  "alias",
  "group",
  "enableCookie",
  "disableCookie",
  "holdConsent",
  "revokeConsent",
  "grantConsent",
];

function installTiktok(host: PixelHost, id: string) {
  const w = host.window;
  if (!w.ttq) {
    // Mirrors the official snippet: an array with method stubs that
    // queue calls, read by events.js through `TiktokAnalyticsObject`.
    const ttq = [] as unknown as unknown[] & Record<string, unknown>;
    for (const m of TTQ_METHODS) {
      ttq[m] = (...args: unknown[]) => {
        ttq.push([m, ...args]);
      };
    }
    ttq._i = {};
    ttq._t = {};
    ttq._o = {};
    w.TiktokAnalyticsObject = "ttq";
    w.ttq = ttq;
  }
  const ttq = w.ttq as Record<string, unknown>;
  (ttq._i as Record<string, unknown>)[id] = [];
  (ttq._t as Record<string, unknown>)[id] = Date.now();
  inject(host, "kp-px-tiktok", PIXEL_SCRIPT_SRC.tiktok(id));
}

function installLine(host: PixelHost, id: string) {
  const w = host.window;
  if (typeof w._lt !== "function") {
    const q = (w._ltq as unknown[] | undefined) ?? [];
    w._ltq = q;
    w._lt = function _lt() {
      // eslint-disable-next-line prefer-rest-params
      q.push(arguments);
    };
  }
  (w._lt as Fn)("init", { customerType: "account", tagId: id });
  inject(host, "kp-px-line", PIXEL_SCRIPT_SRC.line());
}

/**
 * Load every configured destination whose purpose is granted. Safe to
 * call on every consent change; returns the destinations loaded by this
 * call. A narrowed consent stops events to the affected destinations.
 */
export function applyPixelConsent(
  host: PixelHost,
  config: PixelConfig,
  consent: PixelConsent,
): PixelDestination[] {
  const s = state(host);
  s.config = config;
  s.consent = {
    analytics: !!consent.analytics,
    marketing: !!consent.marketing,
  };
  const added: PixelDestination[] = [];
  for (const dest of ["ga4", "meta", "tiktok", "line"] as const) {
    const id = config[dest];
    if (!id || !s.consent[DESTINATION_PURPOSE[dest]] || s.loaded.has(dest)) {
      continue;
    }
    if (dest === "ga4") installGa4(host, id, s.consent);
    else if (dest === "meta") installMeta(host, id);
    else if (dest === "tiktok") installTiktok(host, id);
    else installLine(host, id);
    s.loaded.add(dest);
    added.push(dest);
  }
  if (s.loaded.has("ga4") && typeof host.window.gtag === "function") {
    (host.window.gtag as Fn)("consent", "update", consentMode(s.consent));
  }
  if (!s.initialized) {
    s.initialized = true;
    const held = s.pending.splice(0);
    for (const [name, payload, id] of held) pixelEvent(host, name, payload, id);
  }
  return added;
}

/** Destinations that are loaded AND still consented right now. */
export function activeDestinations(host: PixelHost): PixelDestination[] {
  const s = state(host);
  return [...s.loaded].filter((d) => s.consent[DESTINATION_PURPOSE[d]]);
}

const META_NAMES: Record<PixelEventName, string> = {
  page_view: "PageView",
  view_item: "ViewContent",
  add_to_cart: "AddToCart",
  begin_checkout: "InitiateCheckout",
  purchase: "Purchase",
};
const TIKTOK_NAMES: Record<Exclude<PixelEventName, "page_view">, string> = {
  view_item: "ViewContent",
  add_to_cart: "AddToCart",
  begin_checkout: "InitiateCheckout",
  purchase: "CompletePayment",
};
const LINE_TYPES: Record<Exclude<PixelEventName, "page_view">, string> = {
  view_item: "ViewItemDetail",
  add_to_cart: "AddToCart",
  begin_checkout: "InitiateCheckout",
  purchase: "Conversion",
};

/**
 * Send one standard event to every active destination. No-op without
 * consent (nothing loaded). Returns the destinations it was sent to.
 */
export function pixelEvent(
  host: PixelHost,
  name: PixelEventName,
  payload: PixelEventPayload,
  eventId: string = newEventId(),
): PixelDestination[] {
  const s = state(host);
  if (!s.initialized) {
    if (s.pending.length < 20) s.pending.push([name, payload, eventId]);
    return [];
  }
  const sent = activeDestinations(host);
  const w = host.window;
  const commerce =
    "items" in payload ? (payload as CommercePayload) : undefined;
  for (const dest of sent) {
    if (dest === "ga4") {
      const params: Record<string, unknown> = { event_id: eventId };
      if (commerce) {
        params.currency = commerce.currency;
        params.value = commerce.value;
        params.items = commerce.items.map((i) => ({
          item_id: i.id,
          item_name: i.name,
          price: i.price,
          quantity: i.quantity,
        }));
        if (commerce.transactionId) {
          params.transaction_id = commerce.transactionId;
        }
      }
      (w.gtag as Fn)("event", name, params);
    } else if (dest === "meta") {
      const data = commerce
        ? {
            currency: commerce.currency,
            value: commerce.value,
            content_type: "product",
            content_ids: commerce.items.map((i) => i.id),
            contents: commerce.items.map((i) => ({
              id: i.id,
              quantity: i.quantity,
            })),
            ...(commerce.transactionId
              ? { order_id: commerce.transactionId }
              : {}),
          }
        : {};
      (w.fbq as Fn)("track", META_NAMES[name], data, { eventID: eventId });
    } else if (dest === "tiktok") {
      const ttq = w.ttq as Record<string, Fn>;
      if (name === "page_view") {
        ttq.page();
      } else {
        ttq.track(
          TIKTOK_NAMES[name],
          commerce
            ? {
                currency: commerce.currency,
                value: commerce.value,
                content_type: "product",
                contents: commerce.items.map((i) => ({
                  content_id: i.id,
                  content_name: i.name,
                  price: i.price,
                  quantity: i.quantity,
                })),
              }
            : {},
          { event_id: eventId },
        );
      }
    } else if (dest === "line") {
      const tagId = s.config.line as string;
      if (name === "page_view") {
        (w._lt as Fn)("send", "pv", [tagId]);
      } else {
        (w._lt as Fn)("send", "cv", { type: LINE_TYPES[name], eventId }, [
          tagId,
        ]);
      }
    }
  }
  return sent;
}

/** The real browser host. */
export function browserHost(): PixelHost | null {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return null;
  }
  return {
    document: document as unknown as PixelHost["document"],
    window: window as unknown as Record<string, unknown>,
  };
}

/** Convenience for components: send from the browser, no-op on the server. */
export function trackPixel(
  name: PixelEventName,
  payload: PixelEventPayload,
  eventId?: string,
): void {
  const host = browserHost();
  if (!host) return;
  try {
    pixelEvent(host, name, payload, eventId);
  } catch {
    /* a vendor stub must never break the page */
  }
}
