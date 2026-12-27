-- Admin UI language preference. NULL = follow the KP_ADMIN_LOCALE cookie,
-- then Accept-Language, then ADMIN_DEFAULT_LOCALE (see docs/I18N.md).
ALTER TABLE `users` ADD `admin_locale` text;
