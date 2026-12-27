Unpublish the leftover security-probe test post on www.codustry.com, the same
way Admin → Articles → Unpublish does (togglePublish): status 'draft',
published_at NULL, updated_at now, plus an `article.unpublish` audit row.
The article is kept, not deleted. Both statements only touch the row while it
is still published, so running the task again changes nothing.

check.sql also lists every published article and page, to spot other test posts.
