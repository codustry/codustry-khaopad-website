-- Server-side conversions outbox (consent-gated pixels). Additive.
--
-- One row per order and event (purchase), written at checkout start only
-- when the buyer had granted analytics or marketing consent. The row
-- waits until the order is paid, then a background flush sends it to
-- the configured ad / analytics APIs with the same event id the browser
-- pixel used (dedup). context_json holds the browser identifiers needed
-- for matching (pixel cookies; IP and user agent only with marketing
-- consent). results_json records each destination's outcome.
CREATE TABLE `conversion_outbox` (
	`id` text PRIMARY KEY NOT NULL,
	`order_id` text NOT NULL,
	`event_name` text NOT NULL,
	`event_id` text NOT NULL,
	`context_json` text,
	`status` text DEFAULT 'pending' NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`next_attempt_at` text,
	`results_json` text,
	`last_error` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX `conversion_outbox_order_event_uq` ON `conversion_outbox` (`order_id`,`event_name`);--> statement-breakpoint
CREATE INDEX `conversion_outbox_status_idx` ON `conversion_outbox` (`status`,`next_attempt_at`);
