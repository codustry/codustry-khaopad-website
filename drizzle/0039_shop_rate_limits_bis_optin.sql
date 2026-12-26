-- Public shop endpoints: a durable rate limiter, and double opt-in +
-- unsubscribe for back-in-stock mail.
--
-- 1. shop_rate_limits — fixed-window counters for the guest-facing shop
--    endpoints (order lookup, email-proof order access, discount codes,
--    checkout, back-in-stock). D1 rather than KV for the same reason as
--    auth_reset_throttle (0033): KV reads are cached for >= 60s and are
--    eventually consistent between colos, so a KV counter does not count.
--    One `INSERT ... ON CONFLICT DO UPDATE ... WHERE` decides and records
--    in a single statement. `key` is a SHA-256 digest ("<bucket>:<hash>"),
--    never a raw IP or address.
-- 2. back_in_stock_subscriptions.token / confirmed_at — a subscription is
--    only mailed once its owner confirmed it (double opt-in), and every
--    restock mail carries a one-click unsubscribe link keyed by `token`.
--    Rows that existed before this migration were accepted under the old
--    single-opt-in rule; they are kept as confirmed (so no waitlist is
--    silently dropped) and get a token, so their mail can be unsubscribed.
CREATE TABLE `shop_rate_limits` (
  `key` text PRIMARY KEY NOT NULL,
  `window_start` integer NOT NULL,
  `count` integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
CREATE INDEX `shop_rate_limits_window_idx` ON `shop_rate_limits` (`window_start`);
--> statement-breakpoint
ALTER TABLE `back_in_stock_subscriptions` ADD `token` text;
--> statement-breakpoint
ALTER TABLE `back_in_stock_subscriptions` ADD `confirmed_at` text;
--> statement-breakpoint
UPDATE `back_in_stock_subscriptions`
SET `confirmed_at` = `created_at`, `token` = lower(hex(randomblob(16)))
WHERE `token` IS NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX `back_in_stock_token_uq` ON `back_in_stock_subscriptions` (`token`) WHERE `token` IS NOT NULL;
