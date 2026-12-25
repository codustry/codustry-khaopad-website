-- Search synonyms: admin-managed groups of interchangeable search terms
-- (e.g. "น้ำหอม", "perfume", "fragrance"). Storefront product and article
-- search expand a query with every other term of a matching group (see
-- $lib/search/synonyms). Additive: a new table only, nothing backfilled.
CREATE TABLE IF NOT EXISTS `search_synonyms` (
	`id` text PRIMARY KEY NOT NULL,
	`terms` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
