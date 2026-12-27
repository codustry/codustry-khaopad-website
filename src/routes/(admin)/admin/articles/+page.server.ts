import { fail } from "@sveltejs/kit";
import { requireAuthor } from "$lib/server/auth/require";
import {
  articleListScope,
  canDeleteArticle,
} from "$lib/server/auth/permissions";
import { byString, parseSort, sortRows } from "$lib/server/admin/sort";
import { pageCount, parsePage } from "$lib/pagination";
import type { ArticleFilter, ArticleRecord } from "$lib/server/content/types";
import type { PageServerLoad, Actions } from "./$types";

const STATUSES: ArticleRecord["status"][] = ["draft", "published", "archived"];

const PAGE_SIZE = 50;

/** Sortable columns (#160 C5). `sort` never reaches SQL — it only
 * selects one of these literal comparators over the loaded page. */
const SORTABLE = ["title", "status", "updated"] as const;

const COMPARATORS = {
  title: byString<ArticleRecord>(
    (a) => a.localizations.en?.title ?? a.localizations.th?.title ?? a.slug,
  ),
  status: byString<ArticleRecord>((a) => a.status),
  // ISO strings compare lexically in date order.
  updated: byString<ArticleRecord>((a) => a.updatedAt),
};

export const load: PageServerLoad = async ({ locals, url }) => {
  const statusParam = url.searchParams.get("status");
  const page = parsePage(url.searchParams.get("page"));
  // Authors see their own articles only (the rest would open a 403).
  const scope = articleListScope(locals.user);
  const filter: ArticleFilter = { ...scope, page, limit: PAGE_SIZE };
  if (
    statusParam &&
    STATUSES.includes(statusParam as ArticleRecord["status"])
  ) {
    filter.status = statusParam as ArticleRecord["status"];
  }

  // Trimmed, because a search of only spaces would otherwise LIKE-match
  // every title containing a space — i.e. all of them — while looking to
  // the user like a filter that silently failed.
  const search = url.searchParams.get("q")?.trim();
  if (search) filter.search = search;

  // Counts for the view tabs. A `limit: 1` list returns the provider's
  // total for that status without loading rows; four small COUNT-backed
  // reads, run in parallel with the page itself.
  const countFor = (status?: ArticleRecord["status"]) =>
    locals.content
      .listArticles({
        ...scope,
        ...(status ? { status } : {}),
        page: 1,
        limit: 1,
      })
      .then((r) => r.total)
      .catch(() => undefined);

  const [articles, ...counts] = await Promise.all([
    locals.content.listArticles(filter),
    countFor(),
    ...STATUSES.map((s) => countFor(s)),
  ]);
  const [all, ...byStatus] = counts;

  // In-memory sort over the loaded page (50 rows) — the provider has
  // no orderBy seam yet; see $lib/server/admin/sort. With pagination this
  // orders the current page only; the page itself is newest-first.
  const { sort, dir } = parseSort(url, SORTABLE);
  articles.items = sortRows(articles.items, COMPARATORS, sort, dir);

  return {
    articles,
    page,
    totalPages: pageCount(articles.total, PAGE_SIZE),
    total: articles.total,
    pageSize: PAGE_SIZE,
    counts: {
      all,
      ...Object.fromEntries(STATUSES.map((s, i) => [s, byStatus[i]])),
    } as Record<"all" | ArticleRecord["status"], number | undefined>,
    status: filter.status ?? null,
    search: search ?? "",
    sort,
    dir,
  };
};

export const actions: Actions = {
  delete: async ({ request, locals }) => {
    const user = requireAuthor(locals);
    const form = await request.formData();
    const id = String(form.get("id") ?? "");
    if (!id) return fail(400, { error: "Missing article id" });

    const article = await locals.content.getArticle(id);
    if (!article) return fail(404, { error: "Article not found" });

    if (!canDeleteArticle(user, article.authorId)) {
      return fail(403, { error: "You are not allowed to delete this article" });
    }

    await locals.content.deleteArticle(id);
    return { ok: true };
  },
};
