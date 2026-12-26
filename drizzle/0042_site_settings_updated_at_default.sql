-- #200: give `site_settings.updated_at` a SQL default.
--
-- The column was NOT NULL with no default, so only Drizzle's `$defaultFn`
-- supplied it, and a raw-SQL writer (seed script, `wrangler d1 execute`)
-- doing `INSERT INTO site_settings (key, value) …` failed with
-- "NOT NULL constraint failed: site_settings.updated_at".
--
-- SQLite cannot change a column default in place, so the table is rebuilt:
-- create the new shape, copy every row, drop the old table, rename. The
-- default uses strftime so the stored text has the same ISO-8601 UTC shape
-- `new Date().toISOString()` writes (e.g. 2026-01-02T03:04:05.678Z).
--
-- Safe on existing databases:
-- - every row is copied unchanged (COALESCE only guards a NULL that the
--   old NOT NULL constraint already made impossible);
-- - no foreign key, index, trigger or view references site_settings
--   (checked against every migration up to 0041), so the drop/rename does
--   not cascade and nothing has to be recreated;
-- - no PRAGMA foreign_keys toggle: D1 applies a migration inside a
--   transaction, where that pragma is a no-op, and nothing here needs it.
CREATE TABLE `__new_site_settings` (
	`key` text PRIMARY KEY NOT NULL,
	`value` text NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
--> statement-breakpoint
INSERT INTO `__new_site_settings` (`key`, `value`, `updated_at`)
SELECT `key`, `value`, COALESCE(`updated_at`, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
FROM `site_settings`;
--> statement-breakpoint
DROP TABLE `site_settings`;
--> statement-breakpoint
ALTER TABLE `__new_site_settings` RENAME TO `site_settings`;
