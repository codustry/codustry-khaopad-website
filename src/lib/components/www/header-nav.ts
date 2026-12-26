/**
 * The default header's link list (v5.1 SF-05): the CMS primary menu,
 * then the built-in Blog / Shop / Careers links — each only when the menu
 * does not already link to that section. Appending them unconditionally
 * made a shop whose menu has "Shop" read "Shop … Shop".
 */
export type HeaderNavItem = { id: string; href: string; label: string };

/** "/th/blog/?x=1" and "https://site/en/blog" → "/blog". */
export function sectionPath(href: string, locales: readonly string[]): string {
  let path = href;
  try {
    path = new URL(href, "http://x").pathname;
  } catch {
    /* keep as is */
  }
  const segments = path.split("/").filter(Boolean);
  if (segments.length > 0 && locales.includes(segments[0])) segments.shift();
  return `/${segments.join("/")}`;
}

export function headerNavItems(
  menu: readonly HeaderNavItem[],
  builtIns: readonly HeaderNavItem[],
  locales: readonly string[],
): HeaderNavItem[] {
  const taken = new Set(menu.map((i) => sectionPath(i.href, locales)));
  return [
    ...menu,
    ...builtIns.filter((b) => !taken.has(sectionPath(b.href, locales))),
  ];
}

/**
 * The built-in links the default header offers after the CMS menu.
 * Shop only while the optional shop plugin is on (its routes 404 when
 * off); Careers only when a feed is configured. The CMS menu itself is
 * never filtered here: it is the operator's, and a site may have its
 * own non-shop page at /products.
 */
export function builtInHeaderLinks(opts: {
  href: (path: string) => string;
  labels: { blog: string; shop: string; careers: string };
  hasShop: boolean;
  hasCareers: boolean;
}): HeaderNavItem[] {
  return [
    { id: "kp-blog", href: opts.href("/blog"), label: opts.labels.blog },
    ...(opts.hasShop
      ? [
          {
            id: "kp-shop",
            href: opts.href("/products"),
            label: opts.labels.shop,
          },
        ]
      : []),
    ...(opts.hasCareers
      ? [
          {
            id: "kp-careers",
            href: opts.href("/careers"),
            label: opts.labels.careers,
          },
        ]
      : []),
  ];
}
