/**
 * Build-time computation of the admin-complete locale set.
 *
 * Node only (reads the source tree and `messages/*.json`). Imported by
 * vite.config.ts, which passes the result to the app as
 * `__KP_ADMIN_LOCALES__`, and by the tests. Never import it from app code.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  ADMIN_LOCALE_THRESHOLD,
  catalogCoverage,
  completeAdminLocales,
  extractMessageKeys,
  type Catalog,
} from "./admin-locale";

/** Directories whose message calls make up the admin key set. */
export const ADMIN_SOURCE_DIRS = [
  "src/routes/(admin)",
  "src/lib/components/admin",
];

function walk(dir: string, out: string[]): void {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of entries) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      walk(path, out);
    } else if (
      /\.(svelte|ts|js)$/.test(name) &&
      !/\.(test|spec)\.(ts|js)$/.test(name)
    ) {
      out.push(path);
    }
  }
}

/** Every message key the admin calls. */
export function adminMessageKeys(root: string): Set<string> {
  const files: string[] = [];
  for (const dir of ADMIN_SOURCE_DIRS) walk(join(root, dir), files);
  const keys = new Set<string>();
  for (const file of files) {
    for (const key of extractMessageKeys(readFileSync(file, "utf8"))) {
      keys.add(key);
    }
  }
  return keys;
}

interface InlangSettings {
  baseLocale: string;
  locales: string[];
}

/** The compiled locales and their catalogues, from project.inlang. */
export function readCatalogs(root: string): {
  baseLocale: string;
  catalogs: Record<string, Catalog>;
} {
  const settings = JSON.parse(
    readFileSync(join(root, "project.inlang/settings.json"), "utf8"),
  ) as InlangSettings;
  const catalogs: Record<string, Catalog> = {};
  for (const locale of settings.locales) {
    try {
      catalogs[locale] = JSON.parse(
        readFileSync(join(root, "messages", `${locale}.json`), "utf8"),
      ) as Catalog;
    } catch {
      catalogs[locale] = {};
    }
  }
  return { baseLocale: settings.baseLocale, catalogs };
}

/** Admin coverage (0–1) for every compiled locale. */
export function adminLocaleCoverage(root: string): Record<string, number> {
  const keys = [...adminMessageKeys(root)];
  const { baseLocale, catalogs } = readCatalogs(root);
  const base = catalogs[baseLocale] ?? {};
  return Object.fromEntries(
    Object.entries(catalogs).map(([locale, catalog]) => [
      locale,
      catalogCoverage(keys, catalog, base),
    ]),
  );
}

/** Locales offered in the admin language menu. */
export function computeAdminLocales(
  root: string,
  threshold: number = ADMIN_LOCALE_THRESHOLD,
): string[] {
  const { baseLocale, catalogs } = readCatalogs(root);
  return completeAdminLocales(
    adminMessageKeys(root),
    catalogs,
    baseLocale,
    threshold,
  );
}
