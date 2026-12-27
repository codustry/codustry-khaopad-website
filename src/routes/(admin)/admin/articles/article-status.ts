import * as m from "$lib/paraglide/messages";
import type { ArticleRecord } from "$lib/server/content/types";

/**
 * The status to show for an article: "scheduled" when it is published
 * with a publish date still in the future (the storefront 404s it until
 * then), otherwise the stored status.
 */
export function displayStatus(
  article: Pick<ArticleRecord, "status" | "publishedAt">,
  now: number = Date.now(),
): ArticleRecord["status"] | "scheduled" {
  if (article.status === "published" && article.publishedAt) {
    const t = new Date(article.publishedAt).getTime();
    if (!Number.isNaN(t) && t > now) return "scheduled";
  }
  return article.status;
}

/**
 * What the save button of a new article does, in words: it saves a
 * draft, publishes now or schedules, depending on the chosen status.
 */
export function newArticleSubmitLabel(
  status: ArticleRecord["status"],
  scheduled: boolean,
): string {
  if (status === "published") {
    return scheduled ? m.admin_article_schedule() : m.cms_publish();
  }
  if (status === "draft") return m.cms_save_draft();
  return m.cms_save();
}
