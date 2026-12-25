ALTER TABLE `webhooks` ADD `format` text DEFAULT 'legacy' NOT NULL;--> statement-breakpoint
ALTER TABLE `webhooks` ADD `connector_id` text;