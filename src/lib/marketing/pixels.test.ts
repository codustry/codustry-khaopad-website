import { describe, expect, it } from "vitest";
import {
  applyPixelConsent,
  catalogItemId,
  pixelConfigFromSettings,
  pixelEvent,
  purchaseEventId,
  validPixelId,
  type PixelConfig,
  type PixelHost,
} from "./pixels";
import { PIXEL_CSP, pixelCsp } from "$lib/server/http/csp";

const CONFIG: PixelConfig = {
  ga4: "G-TEST1234",
  meta: "123456789012345",
  tiktok: "CTEST1234567890",
  line: "11111111-2222-3333-4444-555555555555",
};

function fakeHost() {
  const scripts: Array<{ id: string; src: string; async: boolean }> = [];
  const host: PixelHost = {
    document: {
      getElementById: (id) => scripts.find((s) => s.id === id) ?? null,
      createElement: () => ({ id: "", src: "", async: false }),
      head: {
        appendChild: (n) => {
          scripts.push(n as (typeof scripts)[number]);
          return n;
        },
      },
    },
    window: {},
  };
  return { host, scripts };
}

const commerce = {
  currency: "THB",
  value: 1150,
  items: [{ id: "var_1", name: "Pen", price: 1150, quantity: 1 }],
};

describe("consent gating", () => {
  it("loads nothing, and touches no vendor global, without consent", () => {
    const { host, scripts } = fakeHost();
    expect(
      applyPixelConsent(host, CONFIG, { analytics: false, marketing: false }),
    ).toEqual([]);
    expect(scripts).toHaveLength(0);
    for (const g of ["gtag", "dataLayer", "fbq", "ttq", "_lt"]) {
      expect(host.window[g]).toBeUndefined();
    }
    expect(pixelEvent(host, "view_item", commerce)).toEqual([]);
  });

  it("analytics consent loads GA4 only; marketing loads the ad tags", () => {
    const { host, scripts } = fakeHost();
    applyPixelConsent(host, CONFIG, { analytics: true, marketing: false });
    expect(scripts.map((s) => s.id)).toEqual(["kp-px-ga4"]);
    expect(host.window.fbq).toBeUndefined();
    applyPixelConsent(host, CONFIG, { analytics: true, marketing: true });
    expect(scripts.map((s) => s.id)).toEqual([
      "kp-px-ga4",
      "kp-px-meta",
      "kp-px-tiktok",
      "kp-px-line",
    ]);
    expect(scripts.every((s) => s.async && s.src.startsWith("https://"))).toBe(
      true,
    );
    // Idempotent.
    applyPixelConsent(host, CONFIG, { analytics: true, marketing: true });
    expect(scripts).toHaveLength(4);
  });

  it("skips destinations without a valid id", () => {
    const { host, scripts } = fakeHost();
    applyPixelConsent(
      host,
      pixelConfigFromSettings({
        pixelMetaId: "not-an-id",
        pixelGa4Id: "G-OK1234",
      }),
      { analytics: true, marketing: true },
    );
    expect(scripts.map((s) => s.id)).toEqual(["kp-px-ga4"]);
  });

  it("stops sending at once after a withdrawal", () => {
    const { host } = fakeHost();
    applyPixelConsent(host, CONFIG, { analytics: true, marketing: true });
    applyPixelConsent(host, CONFIG, { analytics: false, marketing: false });
    expect(pixelEvent(host, "add_to_cart", commerce)).toEqual([]);
    const dl = host.window.dataLayer as IArguments[];
    const last = Array.from(dl.at(-1)!);
    expect(last.slice(0, 2)).toEqual(["consent", "update"]);
    expect(last[2]).toMatchObject({
      analytics_storage: "denied",
      ad_storage: "denied",
    });
  });

  it("holds early events for the first check only, then drops them", () => {
    const { host } = fakeHost();
    // Page onMount fires before the layout reads the cookie.
    expect(pixelEvent(host, "view_item", commerce, "early")).toEqual([]);
    applyPixelConsent(host, CONFIG, { analytics: false, marketing: false });
    // Nothing allowed at the first check: the held event is gone, so a
    // later opt-in does not send it.
    applyPixelConsent(host, CONFIG, { analytics: false, marketing: true });
    const fbq = host.window.fbq as unknown as { queue: unknown[][] };
    expect(fbq.queue.some((c) => c[0] === "track")).toBe(false);
  });

  it("replays early events to destinations the cookie already allows", () => {
    const { host } = fakeHost();
    pixelEvent(host, "view_item", commerce, "early");
    applyPixelConsent(host, CONFIG, { analytics: false, marketing: true });
    const fbq = host.window.fbq as unknown as { queue: unknown[][] };
    expect(fbq.queue.find((c) => c[0] === "track")).toEqual([
      "track",
      "ViewContent",
      expect.objectContaining({ content_ids: ["var_1"], value: 1150 }),
      { eventID: "early" },
    ]);
  });
});

describe("event payloads", () => {
  function loaded() {
    const { host } = fakeHost();
    applyPixelConsent(host, CONFIG, { analytics: true, marketing: true });
    return host;
  }

  it("sends purchase with one shared event id to every destination", () => {
    const host = loaded();
    const id = purchaseEventId("KHP-2026-00001");
    expect(id).toBe("purchase-KHP-2026-00001");
    const sent = pixelEvent(
      host,
      "purchase",
      { ...commerce, transactionId: "KHP-2026-00001" },
      id,
    );
    expect(sent.sort()).toEqual(["ga4", "line", "meta", "tiktok"]);

    const gaCall = Array.from((host.window.dataLayer as IArguments[]).at(-1)!);
    expect(gaCall[0]).toBe("event");
    expect(gaCall[1]).toBe("purchase");
    expect(gaCall[2]).toMatchObject({
      transaction_id: "KHP-2026-00001",
      event_id: id,
      currency: "THB",
      value: 1150,
      items: [{ item_id: "var_1", item_name: "Pen", price: 1150, quantity: 1 }],
    });

    const fbq = host.window.fbq as unknown as { queue: unknown[][] };
    expect(fbq.queue.at(-1)).toEqual([
      "track",
      "Purchase",
      expect.objectContaining({
        order_id: "KHP-2026-00001",
        contents: [{ id: "var_1", quantity: 1 }],
      }),
      { eventID: id },
    ]);

    const ttq = host.window.ttq as unknown as unknown[][];
    expect(ttq.at(-1)).toEqual([
      "track",
      "CompletePayment",
      expect.objectContaining({
        contents: [
          {
            content_id: "var_1",
            content_name: "Pen",
            price: 1150,
            quantity: 1,
          },
        ],
      }),
      { event_id: id },
    ]);

    const lt = host.window._ltq as IArguments[];
    expect(Array.from(lt.at(-1)!)).toEqual([
      "send",
      "cv",
      { type: "Conversion", eventId: id },
      [CONFIG.line],
    ]);
  });

  it("maps page_view per platform", () => {
    const host = loaded();
    pixelEvent(host, "page_view", {}, "pv1");
    const ttq = host.window.ttq as unknown as unknown[][];
    expect(ttq.at(-1)).toEqual(["page"]);
    const lt = host.window._ltq as IArguments[];
    expect(Array.from(lt.at(-1)!)).toEqual(["send", "pv", [CONFIG.line]]);
  });
});

describe("ids and CSP", () => {
  it("validates ids per platform", () => {
    expect(validPixelId("ga4", "G-ABC123")).toBe("G-ABC123");
    expect(validPixelId("ga4", "UA-1234-1")).toBeNull();
    expect(validPixelId("meta", " 1234567890 ")).toBe("1234567890");
    expect(validPixelId("meta", "12ab")).toBeNull();
    // Settings rows are JSON-parsed on read: digits may arrive as a number.
    expect(validPixelId("meta", 1234567890)).toBe("1234567890");
    expect(validPixelId("line", "<script>")).toBeNull();
  });

  it("adds CSP origins only for configured destinations", () => {
    expect(pixelCsp({})).toBeNull();
    const meta = pixelCsp({ meta: "123" })!;
    expect(meta["script-src"]).toEqual(PIXEL_CSP.meta["script-src"]);
    expect(meta["script-src"]).not.toContain(
      "https://www.googletagmanager.com",
    );
  });
});

describe("catalog item id", () => {
  it("is the SKU when set, else the variant id (the product feeds' rule)", () => {
    expect(catalogItemId({ id: "var_pen", sku: "PEN-BRASS-M" })).toBe(
      "PEN-BRASS-M",
    );
    expect(catalogItemId({ id: "var_pen", sku: null })).toBe("var_pen");
    expect(catalogItemId({ id: "var_pen", sku: "" })).toBe("var_pen");
    expect(catalogItemId({ id: "var_pen", sku: "  " })).toBe("var_pen");
    expect(catalogItemId({ id: "var_pen" })).toBe("var_pen");
  });
});
