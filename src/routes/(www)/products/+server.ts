/** `/products` → `/{locale}/products`. See localeRedirect. */
import { localeRedirect } from "$lib/server/http/locale-redirect";
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = ({ cookies, url }) =>
  localeRedirect(cookies, url, "/products");
