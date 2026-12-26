import { paraglideVitePlugin } from "@inlang/paraglide-js";
import { sveltekit } from "@sveltejs/kit/vite";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";
import { ADMIN_ROUTE_STRATEGIES } from "./src/lib/i18n/route-strategies";

export default defineConfig({
  plugins: [
    paraglideVitePlugin({
      project: "./project.inlang",
      outdir: "./src/lib/paraglide",
      strategy: ["url", "cookie", "baseLocale"],
      // The admin is locale-prefix-free: its locale lives in the cookie
      // (see AdminLocaleToggle + hooks.server.ts). Without this override
      // the client-side `url` strategy matched /admin/* against the
      // unprefixed (= English) pattern, so hydration flipped a Thai admin
      // back to English and rewrote the cookie to `en`.
      routeStrategies: ADMIN_ROUTE_STRATEGIES,
    }),
    tailwindcss(),
    sveltekit(),
  ],
});
