SELECT id, slug, status, published_at, updated_at, created_at, author_id FROM articles WHERE slug = 'security-probe-57419';
SELECT id, action, entity_type, entity_id, metadata, created_at FROM audit_log WHERE entity_id = (SELECT id FROM articles WHERE slug = 'security-probe-57419') ORDER BY created_at;
SELECT a.slug, a.status, a.published_at, l.locale, l.title FROM articles a LEFT JOIN article_localizations l ON l.article_id = a.id WHERE a.status = 'published' ORDER BY a.slug, l.locale;
SELECT p.slug, p.status, p.published_at FROM pages p WHERE p.status = 'published' ORDER BY p.slug;
