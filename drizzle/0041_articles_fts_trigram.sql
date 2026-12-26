-- Rebuild articles_fts: correct external-content triggers + trigram
-- tokenizer.
--
-- 1. Stale terms. 0011 made articles_fts an external-content table but
--    its UPDATE/DELETE triggers issued the rowid-only
--      INSERT INTO articles_fts(articles_fts, rowid) VALUES('delete', old.rowid);
--    For external-content FTS5 tables the 'delete' command must be given
--    the OLD column values — FTS5 uses them to find the tokens to remove.
--    With only the rowid nothing was removed, so a renamed article kept
--    matching its old words forever, and deleted rows left tokens that
--    could attach to a reused rowid. The triggers below pass the old
--    values, exactly as they were indexed (the same COALESCE as the
--    insert trigger), and the final 'rebuild' purges what had piled up.
--
-- 2. Thai search. unicode61 splits on whitespace/punctuation and Thai
--    has neither between words, so a Thai paragraph was one giant token
--    and only the exact full run matched. trigram (SQLite >= 3.34; D1 and
--    better-sqlite3 both have it) indexes every 3-codepoint window, the
--    same choice products_fts made in 0024. Tradeoffs, handled in
--    D1ContentProvider.searchArticles: MATCH needs >= 3 characters (1-2
--    character queries fall back to a LIKE scan of titles), matching is
--    substring-based and case-insensitive, and diacritics are no longer
--    folded ("cafe" does not match "café").
--
-- Safe to re-run: every object is dropped IF EXISTS and rebuilt from
-- article_localizations, which stays the source of truth (no data lives
-- only in the index).

DROP TRIGGER IF EXISTS articles_fts_ai;
--> statement-breakpoint
DROP TRIGGER IF EXISTS articles_fts_ad;
--> statement-breakpoint
DROP TRIGGER IF EXISTS articles_fts_au;
--> statement-breakpoint
DROP TABLE IF EXISTS articles_fts;
--> statement-breakpoint

CREATE VIRTUAL TABLE IF NOT EXISTS articles_fts USING fts5(
  title,
  excerpt,
  body,
  locale UNINDEXED,
  article_id UNINDEXED,
  content = 'article_localizations',
  content_rowid = 'rowid',
  tokenize = 'trigram'
);
--> statement-breakpoint

CREATE TRIGGER IF NOT EXISTS articles_fts_ai AFTER INSERT ON article_localizations BEGIN
  INSERT INTO articles_fts(rowid, title, excerpt, body, locale, article_id)
  VALUES (new.rowid, new.title, COALESCE(new.excerpt, ''), new.body, new.locale, new.article_id);
END;
--> statement-breakpoint

CREATE TRIGGER IF NOT EXISTS articles_fts_ad AFTER DELETE ON article_localizations BEGIN
  INSERT INTO articles_fts(articles_fts, rowid, title, excerpt, body, locale, article_id)
  VALUES ('delete', old.rowid, old.title, COALESCE(old.excerpt, ''), old.body, old.locale, old.article_id);
END;
--> statement-breakpoint

CREATE TRIGGER IF NOT EXISTS articles_fts_au AFTER UPDATE ON article_localizations BEGIN
  INSERT INTO articles_fts(articles_fts, rowid, title, excerpt, body, locale, article_id)
  VALUES ('delete', old.rowid, old.title, COALESCE(old.excerpt, ''), old.body, old.locale, old.article_id);
  INSERT INTO articles_fts(rowid, title, excerpt, body, locale, article_id)
  VALUES (new.rowid, new.title, COALESCE(new.excerpt, ''), new.body, new.locale, new.article_id);
END;
--> statement-breakpoint

INSERT INTO articles_fts(articles_fts) VALUES('rebuild');
