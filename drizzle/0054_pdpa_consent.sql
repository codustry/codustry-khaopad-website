-- PDPA consent v2. Additive only.
--
-- consent_events: append-only log of consent decisions (proof of
-- consent). One row per decision: who (subject_key = user:<id>,
-- email:<sha256> or anon:<id>), what (per-purpose and per-channel
-- values; NULL = not part of this decision), when, under which policy
-- version, from where (banner, footer, account, checkout, unsubscribe,
-- admin), and a keyed hash of the IP. Pruned by retention, always
-- keeping the latest row per identified subject.
CREATE TABLE `consent_events` (
	`id` text PRIMARY KEY NOT NULL,
	`subject_key` text NOT NULL,
	`user_id` text,
	`anon_id` text,
	`email_hash` text,
	`analytics` integer,
	`marketing` integer,
	`personalisation` integer,
	`channel_email` integer,
	`channel_line` integer,
	`channel_sms` integer,
	`action` text NOT NULL,
	`policy_version` text NOT NULL,
	`source` text NOT NULL,
	`ip_hash` text,
	`created_at` text NOT NULL
);--> statement-breakpoint
CREATE INDEX `consent_events_subject_idx` ON `consent_events` (`subject_key`,`created_at`);--> statement-breakpoint
CREATE INDEX `consent_events_created_idx` ON `consent_events` (`created_at`);--> statement-breakpoint
CREATE INDEX `consent_events_user_idx` ON `consent_events` (`user_id`);--> statement-breakpoint
CREATE INDEX `consent_events_email_idx` ON `consent_events` (`email_hash`);--> statement-breakpoint
-- customer_marketing_consent: current per-channel marketing consent for
-- a customer, keyed by normalised email so guest checkouts are covered.
-- Default is opted out on every channel.
CREATE TABLE `customer_marketing_consent` (
	`email` text PRIMARY KEY NOT NULL,
	`user_id` text,
	`email_opt_in` integer DEFAULT 0 NOT NULL,
	`line_opt_in` integer DEFAULT 0 NOT NULL,
	`sms_opt_in` integer DEFAULT 0 NOT NULL,
	`policy_version` text,
	`source` text,
	`updated_at` text NOT NULL
);--> statement-breakpoint
CREATE INDEX `customer_marketing_consent_user_idx` ON `customer_marketing_consent` (`user_id`);--> statement-breakpoint
-- Snapshot of the buyer's consent at checkout (JSON: purposes from the
-- cookie banner, marketing channels from the checkout opt-in, policy
-- version, timestamp). NULL on older and external orders.
ALTER TABLE `shop_orders` ADD `marketing_consent_json` text;
