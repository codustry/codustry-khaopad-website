-- Indexes for foreign-key columns that had no leading index, plus a
-- one-off cleanup of slug redirects that can no longer be valid.
--
-- Every lookup by these columns (hydrating an article's localizations,
-- listing a cart's items, a menu's items, an article's comments, ...)
-- was a full table scan, and so was every ON DELETE CASCADE/SET NULL
-- check on the parent. D1 bills per row read, so this grows with the
-- table. Localization tables get a composite (parent, locale) index,
-- which serves both "all locales of X" and "X in locale L".
--
-- Plain (non-unique) indexes on purpose: a UNIQUE(parent, locale) would
-- fail to apply on a database that already holds a duplicate locale row,
-- and choosing which duplicate to delete is not a migration's call.
--
-- Idempotent: IF NOT EXISTS throughout; the DELETEs only remove rows
-- that resolve to a redirect loop or shadow a live article.

CREATE INDEX IF NOT EXISTS `accounts_user_id_idx` ON `accounts` (`user_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `article_localizations_article_id_locale_idx` ON `article_localizations` (`article_id`, `locale`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `article_tags_tag_id_idx` ON `article_tags` (`tag_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `articles_author_id_idx` ON `articles` (`author_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `articles_category_id_idx` ON `articles` (`category_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `articles_cover_media_id_idx` ON `articles` (`cover_media_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `audit_log_user_id_idx` ON `audit_log` (`user_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `category_localizations_category_id_locale_idx` ON `category_localizations` (`category_id`, `locale`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `media_uploaded_by_idx` ON `media` (`uploaded_by`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `sessions_user_id_idx` ON `sessions` (`user_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `tag_localizations_tag_id_locale_idx` ON `tag_localizations` (`tag_id`, `locale`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `invitations_created_by_idx` ON `invitations` (`created_by`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `invitations_accepted_user_id_idx` ON `invitations` (`accepted_user_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `article_versions_created_by_idx` ON `article_versions` (`created_by`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `article_versions_article_id_locale_version_idx` ON `article_versions` (`article_id`, `locale`, `version`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `slug_redirects_article_id_idx` ON `slug_redirects` (`article_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `content_block_localizations_block_id_locale_idx` ON `content_block_localizations` (`block_id`, `locale`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `navigation_items_menu_id_idx` ON `navigation_items` (`menu_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `page_localizations_page_id_locale_idx` ON `page_localizations` (`page_id`, `locale`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `pages_author_id_idx` ON `pages` (`author_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `form_submissions_form_id_idx` ON `form_submissions` (`form_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `forms_created_by_idx` ON `forms` (`created_by`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `comments_moderated_by_idx` ON `comments` (`moderated_by`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `comments_article_id_idx` ON `comments` (`article_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `api_keys_created_by_idx` ON `api_keys` (`created_by`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `webhook_deliveries_webhook_id_idx` ON `webhook_deliveries` (`webhook_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `webhooks_created_by_idx` ON `webhooks` (`created_by`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `shop_product_options_product_id_idx` ON `shop_product_options` (`product_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `shop_product_option_values_option_id_idx` ON `shop_product_option_values` (`option_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `shop_product_variants_product_id_idx` ON `shop_product_variants` (`product_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `shop_product_variant_options_option_value_id_idx` ON `shop_product_variant_options` (`option_value_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `shop_collection_products_product_id_idx` ON `shop_collection_products` (`product_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `shop_cart_items_variant_id_idx` ON `shop_cart_items` (`variant_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `shop_cart_items_cart_id_idx` ON `shop_cart_items` (`cart_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `shop_order_items_variant_id_idx` ON `shop_order_items` (`variant_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `shop_order_adjustments_order_id_idx` ON `shop_order_adjustments` (`order_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `shop_shipping_methods_zone_id_idx` ON `shop_shipping_methods` (`zone_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `shop_shipping_rates_method_id_idx` ON `shop_shipping_rates` (`method_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `product_reviews_order_id_idx` ON `product_reviews` (`order_id`);
--> statement-breakpoint
-- Self-redirects (a→a) were left by renaming an article back to an old
-- slug; they 301-loop forever.
DELETE FROM `slug_redirects` WHERE `old_slug` = `new_slug`;
--> statement-breakpoint
-- A redirect FROM a slug that a live article now uses is dead weight:
-- the article wins, and the row would mis-route if that article is
-- renamed again.
DELETE FROM `slug_redirects` WHERE `old_slug` IN (SELECT `slug` FROM `articles`);
