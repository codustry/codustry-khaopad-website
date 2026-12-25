/** `/products/<slug>` → `/{locale}/products/<slug>`. See localeRedirect. */
import { localeRedirect } from "$lib/server/http/locale-redirect";
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = ({ cookies, url, params }) =>
  localeRedirect(cookies, url, `/products/${encodeURIComponent(params.slug)}`);
