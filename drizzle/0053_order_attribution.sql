-- Order attribution (first/last touch) for the marketing report.
-- Additive, nullable: carts copy the visitor's consent-gated attribution
-- cookie; orders snapshot the cart's value at checkout. NULL means "no
-- analytics consent" (or an external / older order), never "direct".
ALTER TABLE `shop_carts` ADD `attribution_json` text;--> statement-breakpoint
ALTER TABLE `shop_orders` ADD `attribution_json` text;
