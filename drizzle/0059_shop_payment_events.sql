-- Unapplied money + raw gateway event log. Additive only.
--
-- 1. Money that arrived but could not be applied to its order (paid after
--    the order was cancelled, the wrong amount, a second payment on an
--    already-paid order) is stored as a shop_payment_transactions row with
--    status 'unapplied' (allowed since 0058). The order's axes never move
--    because of it. Staff resolve it (refund it in the gateway dashboard,
--    or settle it with the customer) and mark it resolved; a Beam refund
--    of that exact charge resolves it automatically. "Refund due" is
--    derived: any unapplied row with resolved_at IS NULL.
-- 2. shop_payment_events: one row per gateway decision (webhook, status
--    poll, cron, admin) with the outcome and a PII-free copy of the
--    payload (whitelisted fields only, at most 64 KB). Rows older than
--    180 days are deleted by the shop cron sweep.
ALTER TABLE `shop_payment_transactions` ADD `resolved_at` text;
--> statement-breakpoint
ALTER TABLE `shop_payment_transactions` ADD `resolved_by` text;
--> statement-breakpoint
ALTER TABLE `shop_payment_transactions` ADD `resolution_note` text;
--> statement-breakpoint
CREATE INDEX `shop_payment_tx_unapplied_idx` ON `shop_payment_transactions` (`order_id`) WHERE `status` = 'unapplied' AND `resolved_at` IS NULL;
--> statement-breakpoint
CREATE TABLE `shop_payment_events` (
  `id` text PRIMARY KEY NOT NULL,
  `provider` text NOT NULL,
  `source` text NOT NULL CHECK (`source` IN ('webhook','poll','cron','admin')),
  `event_type` text,
  `provider_charge_id` text,
  `reference` text,
  `amount_satang` integer,
  `currency` text,
  `order_id` text REFERENCES `shop_orders`(`id`) ON DELETE SET NULL,
  `transaction_id` text,
  `outcome` text NOT NULL CHECK (`outcome` IN ('settled','duplicate','refused','ignored','unmatched','failed','recorded','error')),
  `detail` text CHECK (`detail` IS NULL OR length(`detail`) <= 1000),
  `payload` text CHECK (`payload` IS NULL OR length(`payload`) <= 65536),
  `created_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `shop_payment_events_created_idx` ON `shop_payment_events` (`created_at`);
--> statement-breakpoint
CREATE INDEX `shop_payment_events_charge_idx` ON `shop_payment_events` (`provider_charge_id`);
--> statement-breakpoint
CREATE INDEX `shop_payment_events_order_idx` ON `shop_payment_events` (`order_id`, `created_at`);
