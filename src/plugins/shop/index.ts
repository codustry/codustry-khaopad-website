/**
 * @khaopad/plugin-shop — small ecommerce for Thailand-first sites.
 *
 * Ships as an optional plugin so sites that don't sell anything stay
 * lean. Uses the v3.0 plugin runtime.
 *
 * "Optional" is now enforced rather than aspirational (#193): the
 * manifest below sets `optional: true`, so the nav group, the
 * /admin/reports entry, the dashboard panel and the /admin/shop/*
 * routes stay dark until an operator switches Shop on in
 * Settings → Features. Registration still happens at module load
 * (unchanged, and load-order-safe); the ENABLED set is applied at
 * render/request time from site settings.
 *
 * v3.1 scope (#56, in progress):
 *   - Product catalog + variants (this milestone, incremental sub-PRs)
 *
 * v3.2 scope (#57):
 *   - Cart, checkout, Beam payments, orders, shipping, tax, refunds
 *
 * Later:
 *   - v3.4 discounts + abandoned cart (#60)
 *   - v3.x Stripe + Omise adapters (#61)
 *
 * This first sub-PR (2a) ships only the plugin skeleton: registers
 * itself into the runtime, contributes an empty admin section, wires
 * up a placeholder route so the sidebar entry doesn't 404. The real
 * shop tables + admin CRUD land in follow-up sub-PRs.
 */
import {
  ShoppingCart,
  Package,
  Boxes,
  Ticket,
  Wallet,
  ReceiptText,
  BarChart3,
  Megaphone,
} from "@lucide/svelte";
import { defineKhaopadPlugin } from "$lib/plugins/types";
import {
  registerNavGroup,
  shopGroupOrder,
} from "$lib/components/admin/sidebar-nav";
import * as m from "$lib/paraglide/messages";
import { registerWebhookEvent } from "$lib/plugins/webhook-events";

// Register shop-owned webhook events at module load. Storefront
// integrations (inventory sync, analytics pipelines, order fulfilment
// bots) subscribe to these via /admin/webhooks.
registerWebhookEvent("product.created");
registerWebhookEvent("product.updated");
registerWebhookEvent("product.deleted");
registerWebhookEvent("inventory.adjusted");
registerWebhookEvent("collection.created");
registerWebhookEvent("collection.updated");
// Order lifecycle events (#113) — emitted by OrderService through the
// injected emitter; routes wire it to dispatchEvent(). Payloads carry
// order number, the three status axes, totals and channel — no
// customer PII (matches core article events' {id, slug} convention).
registerWebhookEvent("order.created");
registerWebhookEvent("order.paid");
registerWebhookEvent("order.fulfilled");
registerWebhookEvent("order.delivered");
registerWebhookEvent("order.cancelled");
registerWebhookEvent("order.refunded");
// Promotions v2 (0071): uses of connector-managed codes, and local
// pauses of connector-managed promotions.
registerWebhookEvent("discount.reserved");
registerWebhookEvent("discount.redeemed");
registerWebhookEvent("discount.released");
registerWebhookEvent("discount.updated");

// Module-load registration — runs before the first render in both
// client and server bundles. See docs/plugin-authoring.md.
registerNavGroup({
  // `plugin` defaults to the group id, which is already the slug — the
  // gate in listNavGroups() therefore hides this whole group, and with
  // it the /admin/reviews item the reviews plugin appends here. That is
  // correct: reviews are reviews OF shop products.
  id: "shop",
  title: m.nav_shop,
  // Between the core Content (20) and Site (40) groups, rather than the
  // plugin default (1000) below them: on a store, selling is a primary
  // task. A function call, not a constant, for TDZ safety.
  order: shopGroupOrder(),
  items: [
    {
      href: "/admin/shop/orders",
      label: m.shop_admin_orders,
      icon: ShoppingCart,
      roles: ["super_admin", "admin"],
    },
    {
      href: "/admin/shop/products",
      label: m.shop_admin_products,
      icon: Package,
      roles: ["super_admin", "admin", "editor"],
    },
    {
      href: "/admin/shop/collections",
      label: m.shop_admin_collections,
      icon: Boxes,
      roles: ["super_admin", "admin", "editor"],
    },
    {
      href: "/admin/shop/discounts",
      label: m.shop_report_discounts,
      icon: Ticket,
      roles: ["super_admin", "admin"],
    },
    {
      // PR 4: direct PromptPay (merchant ID, account name, hold).
      href: "/admin/shop/payments",
      label: m.shop_admin_payments,
      icon: Wallet,
      roles: ["super_admin", "admin"],
    },
    {
      // PR 5: transfer slips waiting for staff review.
      href: "/admin/shop/payments/slips",
      label: m.shop_slips_nav,
      icon: ReceiptText,
      roles: ["super_admin", "admin"],
    },
    {
      // D5: the finance report. It used to sit in the core "main" group
      // beside the dashboard; the redesigned nav puts it with the rest of
      // the store. Hiding the shop group hides it too.
      href: "/admin/reports",
      label: m.shop_report_title,
      icon: BarChart3,
      roles: ["super_admin", "admin"],
      plugin: "shop",
    },
    {
      // Revenue by channel / campaign / discount code (0053 attribution).
      href: "/admin/reports/marketing",
      label: m.shop_mkt_title,
      icon: Megaphone,
      roles: ["super_admin", "admin"],
      plugin: "shop",
    },
  ],
});

export default defineKhaopadPlugin({
  slug: "shop",
  name: "Shop",
  version: "0.3.0",
  description:
    "Small ecommerce: products, variants, cart, checkout (BeamCheckout for Thailand)",
  // #193 — opt-in, off by default. A site that sells nothing must not
  // be shown an empty Products list it can accidentally write into.
  optional: true,
  async onInit(ctx) {
    // Register BeamCheckout provider at first-request time (needs env).
    // Skip silently when Beam credentials aren't set — the shop still
    // ships product catalog + cart, checkout will surface a helpful
    // 503 if a payment attempt fires without a configured provider.
    //
    // Only ENV credentials are read here. This module is reachable from
    // the browser bundle (sidebar-nav → registrations → this file), so it
    // must never import the secrets service — that would pull decryption
    // and the BETTER_AUTH_SECRET-derived key toward the client.
    //
    // DB-stored credentials are resolved per-request instead, in
    // `beam-config.server.ts`. That also keeps a rotated key effective
    // immediately, rather than pinning whatever existed at boot.
    const beamMerchantId = ctx.env.BEAM_MERCHANT_ID;
    const beamKey = ctx.env.BEAM_API_KEY;
    const beamWebhookSecret = ctx.env.BEAM_WEBHOOK_SECRET;
    if (beamMerchantId && beamKey && beamWebhookSecret) {
      const { BeamPaymentProvider } = await import("./beam");
      const { registerPaymentProvider } = await import("./payment");
      registerPaymentProvider(
        new BeamPaymentProvider({
          merchantId: beamMerchantId,
          apiKey: beamKey,
          webhookSecret: beamWebhookSecret,
          baseUrl: ctx.env.BEAM_BASE_URL,
        }),
      );
    }
  },
});
