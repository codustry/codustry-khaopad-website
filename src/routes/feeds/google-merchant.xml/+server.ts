/**
 * GET /feeds/google-merchant.xml — Google Merchant Center feed in the
 * site's default locale. Other locales and channels are served by
 * /feeds/[feed]; the builder lives in $lib/server/shop/feeds.
 */
import { serveFeed } from "$lib/server/shop/feeds";
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = ({ url, platform, locals }) =>
  serveFeed(
    { channel: "google-merchant", format: "xml", locale: null },
    { url, platform, locals },
  );
