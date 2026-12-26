-- Durable webhook delivery (#113).
--
-- A webhook_deliveries row used to be one HTTP attempt: the dispatcher
-- tried three times inline and wrote a row per try. `next_attempt_at`
-- was written but nothing ever read it, so a receiver that was down for
-- a minute lost the event for good.
--
-- From here on a row is one delivery of one event to one webhook, updated
-- in place on every attempt:
--
--   event_id    stable id of the event, identical for every attempt and
--               every webhook. Sent as `X-Khaopad-Event-Id` (and in the
--               body as `eventId`) so receivers can dedupe retries.
--   status      pending | succeeded | failed | dead.
--               pending   waiting for its next attempt at next_attempt_at
--               succeeded the receiver answered 2xx
--               failed    a non-retryable answer (most 4xx, a 3xx, a URL
--                         that no longer validates); not retried
--               dead      every retry was used up
--   updated_at  time of the last attempt (or requeue).
--
-- `attempt` keeps its meaning (attempts made so far) and `next_attempt_at`
-- is now drained by /api/webhooks/cron/retry.
--
-- Additive: three nullable/defaulted columns, two indexes. Rows written
-- before this migration are per-attempt records with no event id; they
-- take their own id as the event id and a terminal status (succeeded if
-- ok, failed otherwise), so the retry sweep never picks them up.
ALTER TABLE `webhook_deliveries` ADD `event_id` text;
--> statement-breakpoint
ALTER TABLE `webhook_deliveries` ADD `status` text DEFAULT 'pending' NOT NULL;
--> statement-breakpoint
ALTER TABLE `webhook_deliveries` ADD `updated_at` text;
--> statement-breakpoint
UPDATE `webhook_deliveries`
   SET `event_id` = `id`,
       `status` = CASE WHEN `ok` = 1 THEN 'succeeded' ELSE 'failed' END,
       `updated_at` = `created_at`;
--> statement-breakpoint
-- The retry sweep: pending rows whose next attempt is due.
CREATE INDEX IF NOT EXISTS `webhook_deliveries_status_next_attempt_idx` ON `webhook_deliveries` (`status`, `next_attempt_at`);
--> statement-breakpoint
-- The admin delivery log (newest first) and retention pruning.
CREATE INDEX IF NOT EXISTS `webhook_deliveries_created_at_idx` ON `webhook_deliveries` (`created_at`);
