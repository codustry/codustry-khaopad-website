-- Payment ledger: one row per payment attempt, plus the method an order
-- was paid with. Additive only: a new table and one nullable column.
--
-- 1. shop_payment_transactions records every attempt to take money for
--    an order (a Beam QR, a Beam payment link, a Stripe session, later a
--    staff-recorded transfer). shop_orders.provider_name /
--    provider_charge_id stay as the projection every existing reader
--    uses; OrderService.markPaid is still the only thing that decides an
--    order is paid, and it writes the ledger in the SAME D1 batch as the
--    order flip, so the two can never disagree.
--      kind:   charge   — a gateway attempt (Beam, Stripe)
--              manual   — recorded by staff (bank transfer, cash, …)
--              external — paid in another system (Tonbab POS sync)
--      status: pending → succeeded | failed | cancelled (superseded by a
--              newer attempt; money can still arrive on it, so a
--              cancelled row may still become succeeded).
--              `unapplied` is reserved for money that arrived but could
--              not be applied to the order (written from 0059 on); it is
--              in the CHECK now so that change needs no table rebuild.
--      provider_ref:       the id the attempt was created with (Beam
--                          payment-link id or charge id, Stripe session)
--      provider_charge_id: the id of the captured charge, set on success
--      fee_satang:         gateway fee when known; NULL = unknown
--      settlement_ref:     payout / remittance id, when an ERP sends it
-- 2. shop_orders.payment_method: promptpay | card | truemoney | linepay |
--    bank_transfer | cash | other, copied from the succeeded row.
-- 3. Backfill: exactly one succeeded row per order that has a paid_at,
--    from the order's own columns. A charge id shared by two orders
--    (test data) is kept on the oldest row only, so the unique index
--    below can never fail this migration.
CREATE TABLE `shop_payment_transactions` (
  `id` text PRIMARY KEY NOT NULL,
  `order_id` text NOT NULL REFERENCES `shop_orders`(`id`) ON DELETE CASCADE,
  `kind` text DEFAULT 'charge' NOT NULL CHECK (`kind` IN ('charge','manual','external')),
  `provider` text NOT NULL,
  `method` text,
  `provider_ref` text,
  `provider_charge_id` text,
  `reference` text,
  `status` text NOT NULL CHECK (`status` IN ('pending','succeeded','failed','cancelled','unapplied')),
  `amount_satang` integer NOT NULL CHECK (`amount_satang` >= 0),
  `currency` text DEFAULT 'THB' NOT NULL,
  `fee_satang` integer CHECK (`fee_satang` IS NULL OR `fee_satang` >= 0),
  `settlement_ref` text,
  `attempt` text,
  `created_by` text,
  `note` text,
  `created_at` text NOT NULL,
  `processed_at` text,
  `updated_at` text NOT NULL
);
--> statement-breakpoint
ALTER TABLE `shop_orders` ADD `payment_method` text;
--> statement-breakpoint
INSERT INTO `shop_payment_transactions` (
  `id`, `order_id`, `kind`, `provider`, `method`, `provider_ref`,
  `provider_charge_id`, `reference`, `status`, `amount_satang`, `currency`,
  `note`, `created_at`, `processed_at`, `updated_at`
)
SELECT
  'ptx_bf_' || o.`id`,
  o.`id`,
  CASE WHEN o.`external_source` IS NOT NULL AND o.`provider_name` IS NULL
    THEN 'external' ELSE 'charge' END,
  COALESCE(o.`provider_name`,
    CASE WHEN o.`external_source` IS NOT NULL THEN 'external' ELSE 'unknown' END),
  NULL,
  NULLIF(o.`provider_charge_id`, ''),
  CASE WHEN f.`first_id` < o.`id`
    THEN NULL ELSE NULLIF(o.`provider_charge_id`, '') END,
  CASE WHEN o.`external_source` IS NOT NULL
    THEN o.`external_source` || ':' || COALESCE(o.`external_id`, '')
    ELSE o.`order_number` END,
  'succeeded',
  o.`total_satang`,
  'THB',
  'backfill (0058)',
  o.`paid_at`,
  o.`paid_at`,
  o.`paid_at`
FROM `shop_orders` o
-- The oldest paid order per (provider, charge id), worked out once with
-- a GROUP BY. A correlated "is there an older order with this charge"
-- subquery per row has no index to use (shop_orders.provider_charge_id
-- is not indexed), so it grows with the square of the order count and
-- passes D1's 30 s statement limit at a few tens of thousands of paid
-- orders.
LEFT JOIN (
  SELECT `provider_charge_id` AS `charge_id`,
         COALESCE(`provider_name`, '') AS `provider_key`,
         MIN(`id`) AS `first_id`
    FROM `shop_orders`
   WHERE `paid_at` IS NOT NULL AND `provider_charge_id` IS NOT NULL
   GROUP BY `provider_charge_id`, COALESCE(`provider_name`, '')
) f ON f.`charge_id` = o.`provider_charge_id`
   AND f.`provider_key` = COALESCE(o.`provider_name`, '')
WHERE o.`paid_at` IS NOT NULL AND o.`total_satang` >= 0;
--> statement-breakpoint
CREATE INDEX `shop_payment_tx_order_idx` ON `shop_payment_transactions` (`order_id`, `created_at`);
--> statement-breakpoint
CREATE INDEX `shop_payment_tx_ref_idx` ON `shop_payment_transactions` (`provider_ref`);
--> statement-breakpoint
CREATE UNIQUE INDEX `shop_payment_tx_charge_uq` ON `shop_payment_transactions` (`provider`, `provider_charge_id`) WHERE `provider_charge_id` IS NOT NULL AND `status` IN ('succeeded','unapplied');
--> statement-breakpoint
CREATE UNIQUE INDEX `shop_payment_tx_one_pending_uq` ON `shop_payment_transactions` (`order_id`) WHERE `status` = 'pending';
