import { paraglideVitePlugin } from "@inlang/paraglide-js";
import { sveltekit } from "@sveltejs/kit/vite";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import { ADMIN_ROUTE_STRATEGIES } from "./src/lib/i18n/route-strategies";
import { computeAdminLocales } from "./src/lib/i18n/admin-locale-coverage";

// Locales whose admin strings are at least 98% translated. Only these
// appear in the admin language menu (see $lib/i18n/admin-locale.ts).
const ADMIN_LOCALES = computeAdminLocales(
  fileURLToPath(new URL(".", import.meta.url)),
);

export default defineConfig({
  define: {
    __KP_ADMIN_LOCALES__: JSON.stringify(ADMIN_LOCALES),
  },
  plugins: [
    paraglideVitePlugin({
      project: "./project.inlang",
      outdir: "./src/lib/paraglide",
      strategy: ["url", "cookie", "baseLocale"],
      // The admin is locale-prefix-free: its locale lives in its own
      // KP_ADMIN_LOCALE cookie (see AdminLocaleToggle + hooks.server.ts).
      // Without this override the client-side `url` strategy matched
      // /admin/* against the unprefixed (= English) pattern, so hydration
      // flipped a Thai admin back to English.
      routeStrategies: ADMIN_ROUTE_STRATEGIES,
    }),
    tailwindcss(),
    sveltekit(),
  ],
});
