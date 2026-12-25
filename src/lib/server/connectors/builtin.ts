/**
 * Connectors that ship with Khao Pad. Importing this module registers
 * them; `$lib/server/connectors` does so for you.
 */
import { defineConnector, registerConnector } from "./manifest";
import { createTonbabPairing, tonbabOnDisconnect } from "./tonbab";

/**
 * Tonbab (ต้นแบบ): POS, marketplaces, stock and accounting. Tonbab is
 * the hub: it pulls web orders for its ledger and VAT reports, pushes
 * POS sales here as mirror orders, and, once paired, owns stock counts.
 * Pairing, the handshake and the stock-owner rule live in ./tonbab.ts.
 * (Manual pairing via Settings → Connections still works for installs
 * that set the secrets by hand.)
 */
export const tonbabConnector = defineConnector({
  id: "tonbab",
  name: { en: "Tonbab", th: "ต้นแบบ" },
  description: {
    en: "POS sales, marketplace orders, stock and accounting. Tonbab books web orders in its ledger and VAT reports, and keeps stock counts in step.",
    th: "ยอดขายหน้าร้าน (POS) ออเดอร์มาร์เก็ตเพลส สต็อก และบัญชี ต้นแบบบันทึกออเดอร์เว็บเข้าบัญชีและรายงานภาษี และอัปเดตสต็อกให้ตรงกัน",
  },
  capabilities: [
    "orders.export",
    "orders.import",
    "inventory.sync",
    "accounting.post",
  ],
  auth: "pairing_code",
  singleton: true,
  createPairing: (deps, input) => createTonbabPairing(deps, input),
  onDisconnect: (ctx) =>
    tonbabOnDisconnect({ env: ctx.env, content: ctx.content }, ctx.connector),
});

registerConnector(tonbabConnector);
