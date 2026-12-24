CREATE TABLE `connectors` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`config` text DEFAULT '{}' NOT NULL,
	`capabilities` text DEFAULT '[]' NOT NULL,
	`secret_refs` text DEFAULT '[]' NOT NULL,
	`api_key_id` text,
	`webhook_id` text,
	`cursor` text,
	`last_run_at` text,
	`last_inbound_at` text,
	`last_outbound_at` text,
	`last_error` text,
	`last_error_at` text,
	`created_by` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`api_key_id`) REFERENCES `api_keys`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `connectors_kind_idx` ON `connectors` (`kind`);--> statement-breakpoint
CREATE TABLE `sync_jobs` (
	`id` text PRIMARY KEY NOT NULL,
	`connector_id` text NOT NULL,
	`kind` text NOT NULL,
	`payload` text DEFAULT '{}' NOT NULL,
	`status` text DEFAULT 'queued' NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`next_attempt_at` text NOT NULL,
	`locked_until` text,
	`last_error` text,
	`result` text,
	`dedupe_key` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`finished_at` text,
	FOREIGN KEY (`connector_id`) REFERENCES `connectors`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `sync_jobs_due_idx` ON `sync_jobs` (`status`,`next_attempt_at`);--> statement-breakpoint
CREATE INDEX `sync_jobs_connector_created_idx` ON `sync_jobs` (`connector_id`,`created_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `sync_jobs_dedupe_idx` ON `sync_jobs` (`connector_id`,`dedupe_key`) WHERE dedupe_key IS NOT NULL AND status IN ('queued', 'running');