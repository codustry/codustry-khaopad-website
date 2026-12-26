-- Transfer-slip checks for direct-PromptPay orders. Additive only: one
-- new table and one new partial unique index on the payment ledger.
--
-- 1. shop_slip_checks: one row per slip a customer (or staff) sent for an
--    order. The slip image lives in a PRIVATE R2 location
--    (`private/slips/<order>/<check>`), never under a public key; the
--    row keeps the key until the retention sweep deletes the object
--    (slip_r2_key → NULL, slip_deleted_at set). The provider's raw answer
--    (payer name, payer account) is never stored: only the facts the
--    check needs (amount, time, the masked receiver the bank printed).
--      status: needs_review — waiting for staff (no provider, provider
--                             down, no readable QR, receiver hidden)
--              mismatch     — the provider answered, and something does
--                             not fit (amount, receiver, date, not found)
--              duplicate    — the transaction ref was already used; can
--                             never be approved
--              approved     — a payment row exists (approved_via says who)
--              rejected     — staff refused it (customer_note says why)
-- 2. One live check per bank transaction ref (`<bank>:<transRef>`), across
--    every order: a reused slip is a hard block. Rejected and duplicate
--    rows do not count, so a slip refused by mistake can be sent again.
-- 3. The ledger refuses a second applied payment for the same slip
--    (reference `slip:<bank>:<transRef>`), the third duplicate layer.
CREATE TABLE `shop_slip_checks` (
  `id` text PRIMARY KEY NOT NULL,
  `order_id` text NOT NULL REFERENCES `shop_orders`(`id`) ON DELETE CASCADE,
  `source` text NOT NULL CHECK (`source` IN ('customer','staff')),
  `slip_r2_key` text,
  `slip_mime` text,
  `slip_bytes` integer CHECK (`slip_bytes` IS NULL OR `slip_bytes` >= 0),
  `slip_deleted_at` text,
  `qr_payload` text CHECK (`qr_payload` IS NULL OR length(`qr_payload`) <= 512),
  `trans_ref` text CHECK (`trans_ref` IS NULL OR `trans_ref` GLOB '[0-9][0-9][0-9]:*'),
  `expected_satang` integer NOT NULL CHECK (`expected_satang` >= 0),
  `slip_amount_satang` integer CHECK (`slip_amount_satang` IS NULL OR `slip_amount_satang` >= 0),
  `slip_at` text,
  `receiver_proxy` text CHECK (`receiver_proxy` IS NULL OR length(`receiver_proxy`) <= 64),
  `checks_json` text DEFAULT '{}' NOT NULL CHECK (length(`checks_json`) <= 1000),
  `provider` text CHECK (`provider` IS NULL OR `provider` IN ('easyslip','thunder','slipok')),
  `provider_status` text NOT NULL CHECK (`provider_status` IN ('not_configured','verified','rejected','unavailable','skipped')),
  `provider_note` text CHECK (`provider_note` IS NULL OR length(`provider_note`) <= 500),
  `status` text NOT NULL CHECK (`status` IN ('needs_review','mismatch','duplicate','approved','rejected')),
  `duplicate_of_check` text,
  `duplicate_of_payment` text,
  `approved_via` text CHECK (`approved_via` IS NULL OR `approved_via` IN ('provider','staff')),
  `payment_tx_id` text,
  `decided_by` text,
  `decided_at` text,
  `decision_note` text CHECK (`decision_note` IS NULL OR length(`decision_note`) <= 500),
  `customer_note` text CHECK (`customer_note` IS NULL OR length(`customer_note`) <= 500),
  `created_by` text,
  `created_at` text NOT NULL,
  `updated_at` text NOT NULL,
  CHECK (`status` <> 'approved' OR (`approved_via` IS NOT NULL AND `payment_tx_id` IS NOT NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `shop_slip_checks_ref_live_uq` ON `shop_slip_checks` (`trans_ref`) WHERE `trans_ref` IS NOT NULL AND `status` NOT IN ('rejected','duplicate');
--> statement-breakpoint
CREATE INDEX `shop_slip_checks_queue_idx` ON `shop_slip_checks` (`status`, `created_at`);
--> statement-breakpoint
CREATE INDEX `shop_slip_checks_order_idx` ON `shop_slip_checks` (`order_id`, `created_at`);
--> statement-breakpoint
CREATE INDEX `shop_slip_checks_retention_idx` ON `shop_slip_checks` (`created_at`) WHERE `slip_r2_key` IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX `shop_payment_tx_slip_ref_uq` ON `shop_payment_transactions` (`reference`) WHERE `reference` LIKE 'slip:%' AND `status` IN ('succeeded','unapplied');
