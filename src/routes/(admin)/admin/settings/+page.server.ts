import { dbErrorMessage } from "$lib/db-error";
import { error, fail, redirect } from "@sveltejs/kit";
import { dev } from "$app/environment";
import { canManageSettings } from "$lib/server/auth/permissions";
import { logAudit } from "$lib/server/audit";
import { titleTemplateError } from "$lib/seo/title-template";
import { listEnabledPlugins } from "$lib/plugins/runtime";
import {
  OPTIONAL_PLUGIN_SLUGS,
  normalizeEnabledPlugins,
} from "$lib/plugins/optional";
import type { Actions, PageServerLoad } from "./$types";

/**
 * #193 — the Features card's catalogue: every INSTALLED plugin whose
 * manifest declares `optional: true`.
 *
 * Derived from the manifests rather than hard-coded, so a downstream
 * that adds its own optional plugin gets a switch for free — the whole
 * point of putting the flag in the manifest instead of in each site's
 * sidebar edits.
 */
const DEV_ONLY_PLUGINS = new Set(["hello"]);

function listOptionalPlugins() {
  return (
    listEnabledPlugins()
      .filter((p) => p.optional)
      // The reference plugin is a developer demo: offered only in dev.
      .filter((p) => dev || !DEV_ONLY_PLUGINS.has(p.slug))
      .map((p) => ({
        slug: p.slug,
        name: p.name,
        description: p.description ?? "",
      }))
  );
}

export const load: PageServerLoad = async ({ locals }) => {
  if (!locals.user) throw redirect(302, "/admin/login");
  if (!canManageSettings(locals.user)) {
    throw error(403, "Only admins and super admins can manage site settings.");
  }
  const settings = await locals.content.getSettings();
  return {
    settings,
    optionalPlugins: listOptionalPlugins(),
    enabledPlugins: normalizeEnabledPlugins(settings.enabledPlugins),
  };
};

function requireSettingsManager(locals: App.Locals) {
  if (!locals.user) throw error(401, "Not authenticated");
  if (!canManageSettings(locals.user)) {
    throw error(403, "Only admins and super admins can manage site settings.");
  }
}

/** Coerce a comma-separated locale string (e.g. "en,th") into a clean array. */
function parseLocales(input: string): string[] {
  return input
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Loose locale shape — narrowed to the project's Locale union by the time
 *  we hand it to updateSettings. We don't import Locale here to avoid
 *  circular deps; getSettings() round-trips through `SiteSettings` shape. */

export const actions: Actions = {
  default: async ({ request, locals, platform }) => {
    requireSettingsManager(locals);

    const form = await request.formData();
    const siteName = String(form.get("site_name") ?? "").trim();
    // SEO title template for resource pages, e.g. "{title} | {site}".
    // Rendered as text in <title>, never as markup; only length and the
    // {title} placeholder are checked.
    const seoTitleTemplate = String(form.get("seo_title_template") ?? "")
      .replace(/\s+/g, " ")
      .trim();
    const defaultLocale = String(form.get("default_locale") ?? "").trim();
    const supportedLocalesRaw = String(
      form.get("supported_locales") ?? "",
    ).trim();
    const cdnBaseUrl = String(form.get("cdn_base_url") ?? "").trim();
    // v1.8: optional Cloudflare Web Analytics token. Empty string =
    // off; presence injects the official beacon snippet on every
    // public page. Stored in site_settings (no env var needed).
    const cfaToken = String(form.get("cfa_token") ?? "").trim();
    // v2.0b: optional newsletter config. All three fields are
    // independently optional — the public subscribe form falls back
    // to single-opt-in when no provider is set, so editors can start
    // collecting emails before wiring up Resend.
    const newsletterResendKey = String(
      form.get("newsletter_resend_key") ?? "",
    ).trim();
    const newsletterSenderAddress = String(
      form.get("newsletter_sender") ?? "",
    ).trim();
    const newsletterAllowSingleOptIn =
      form.get("newsletter_allow_single_opt_in") === "on";
    // v2.0c: site-wide comments kill switch. Defaults to off so a
    // fresh deploy never accidentally exposes a comment form. Per-
    // article overrides via `articles.commentsMode` ("on" / "off")
    // still apply regardless.
    const commentsEnabled = form.get("comments_enabled") === "on";
    // #199: anonymous install telemetry opt-in. Default off — see
    // docs/TELEMETRY.md. The env veto (KHAOPAD_TELEMETRY_DISABLED=1)
    // is checked at send time and overrides this either way, so an
    // operator can hard-disable without reaching this form.
    const telemetryEnabled = form.get("telemetry_enabled") === "on";
    // v3.16 (C4): operator email for new-paid-order notifications.
    // Empty = notifications off.
    const shopNotifyEmail = String(form.get("shop_notify_email") ?? "").trim();
    // v3.17 (D5): merchant identity for the finance report header —
    // ใบกำกับภาษี groundwork. Both optional; free-text on purpose (the
    // tax id is 13 digits for Thai entities but foreign merchants
    // exist, so no format is enforced here).
    const merchantLegalName = String(
      form.get("merchant_legal_name") ?? "",
    ).trim();
    const merchantTaxId = String(form.get("merchant_tax_id") ?? "").trim();
    // v3.17 (D6): design settings — primary color, header logo, hero
    // copy per locale. All optional; empty clears back to defaults.
    const themePrimaryColor = String(
      form.get("theme_primary_color") ?? "",
    ).trim();
    const themeLogoMediaId = String(
      form.get("theme_logo_media_id") ?? "",
    ).trim();
    // #174 Step 5 — theme tokens promoted from CSS into config. Same
    // contract as themePrimaryColor: each value is interpolated into an
    // inline style attribute on the public layout root, so validation
    // below is strict by necessity, not taste.
    const themeBackgroundColor = String(
      form.get("theme_background_color") ?? "",
    ).trim();
    const themeForegroundColor = String(
      form.get("theme_foreground_color") ?? "",
    ).trim();
    const themeAccentColor = String(
      form.get("theme_accent_color") ?? "",
    ).trim();
    const themeRadius = String(form.get("theme_radius") ?? "").trim();
    const themeFontDisplay = String(
      form.get("theme_font_display") ?? "",
    ).trim();
    const heroTitleEn = String(form.get("hero_title_en") ?? "").trim();
    const heroTitleTh = String(form.get("hero_title_th") ?? "").trim();
    const heroSubtitleEn = String(form.get("hero_subtitle_en") ?? "").trim();
    const heroSubtitleTh = String(form.get("hero_subtitle_th") ?? "").trim();

    // #193 — Features card. One checkbox per installed optional plugin,
    // named `feature_<slug>`. Reading them by iterating the KNOWN slug
    // list (rather than scanning form keys for a prefix) means a forged
    // field cannot enable something that isn't installed.
    const enabledPlugins = OPTIONAL_PLUGIN_SLUGS.filter(
      (slug) => form.get(`feature_${slug}`) === "on",
    );

    if (!siteName) return fail(400, { error: "Site name is required." });
    const templateError = titleTemplateError(seoTitleTemplate);
    if (templateError) {
      return fail(400, {
        error:
          templateError === "too_long"
            ? "Title template must be 120 characters or fewer."
            : "Title template must contain {title}, e.g. {title} | {site}.",
      });
    }
    // Strict hex gate: this value lands inside an inline style
    // attribute on the public layout's root element, so nothing but
    // #rgb/#rrggbb may ever pass (no CSS injection surface).
    if (
      themePrimaryColor &&
      !/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(themePrimaryColor)
    ) {
      return fail(400, {
        error: "Primary color must be a hex value like #1a73e8.",
      });
    }
    // #174 Step 5 — same strict hex gate for every theme color token.
    for (const [label, value] of [
      ["Background color", themeBackgroundColor],
      ["Foreground color", themeForegroundColor],
      ["Accent color", themeAccentColor],
    ] as const) {
      if (value && !/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(value)) {
        return fail(400, {
          error: `${label} must be a hex value like #1a73e8.`,
        });
      }
    }
    // Radius: strict CSS length — number + px/rem/em, nothing else — and
    // capped so a typo can't produce a comically broken storefront
    // (100px / 10rem / 10em is already far past any sane corner).
    if (themeRadius) {
      const radiusMatch = /^(\d+(?:\.\d+)?)(px|rem|em)$/.exec(themeRadius);
      const radiusCap = radiusMatch ? (radiusMatch[2] === "px" ? 100 : 10) : 0;
      if (!radiusMatch || Number(radiusMatch[1]) > radiusCap) {
        return fail(400, {
          error:
            "Corner radius must be a CSS length like 12px, 0.75rem or 1em (max 100px / 10rem / 10em).",
        });
      }
    }
    // Font family: this lands verbatim inside a style attribute, so the
    // whitelist is deliberately narrow — letters, digits, spaces, commas
    // and hyphens, max 120 chars. No quotes (multi-word families are
    // valid unquoted in CSS), no semicolons/braces/parens, so neither a
    // declaration break nor url(...) can ever be smuggled in.
    if (
      themeFontDisplay &&
      !/^[A-Za-z0-9][A-Za-z0-9 ,-]{0,119}$/.test(themeFontDisplay)
    ) {
      return fail(400, {
        error:
          "Display font must be a plain font-family list (letters, digits, spaces, commas, hyphens — no quotes), e.g. Playfair Display, serif.",
      });
    }
    const supported = parseLocales(supportedLocalesRaw);
    if (supported.length === 0) {
      return fail(400, { error: "At least one supported locale is required." });
    }
    if (!supported.includes(defaultLocale)) {
      return fail(400, {
        error: `Default locale "${defaultLocale}" must be one of the supported locales (${supported.join(", ")}).`,
      });
    }

    try {
      await locals.content.updateSettings({
        siteName,
        seoTitleTemplate: seoTitleTemplate || undefined,
        // The Locale union is narrow ("en" | "th") in our project today.
        // We trust the supported-locales validation above and cast.
        defaultLocale: defaultLocale as "en" | "th",
        supportedLocales: supported as Array<"en" | "th">,
        cdnBaseUrl: cdnBaseUrl || undefined,
        cfaToken: cfaToken || undefined,
        // Newsletter (v2.0b). Stored under namespaced keys so they
        // group together visually in any future settings export and
        // don't collide with shorter top-level keys.
        "newsletter.resendKey": newsletterResendKey || undefined,
        "newsletter.senderAddress": newsletterSenderAddress || undefined,
        "newsletter.allowSingleOptIn": newsletterAllowSingleOptIn,
        // Comments (v2.0c) — site-wide kill switch.
        commentsEnabled,
        // Telemetry (#199) — always written as a boolean so switching
        // it back OFF persists as an explicit false rather than
        // deleting the row and re-reading as "never decided".
        telemetryEnabled,
        // Optional plugins (#193). Always written as an array — an
        // empty one is meaningful ("everything switched off") and must
        // persist, so this is deliberately NOT collapsed to undefined
        // the way the optional string fields above are.
        enabledPlugins,
        // Shop notifications (v3.16 C4).
        shopNotifyEmail: shopNotifyEmail || undefined,
        // Merchant tax identity (v3.17 D5) — finance report header.
        merchantLegalName: merchantLegalName || undefined,
        merchantTaxId: merchantTaxId || undefined,
        // Design (v3.17 D6). Hero objects collapse to undefined when
        // every locale is blank so the settings rows get deleted
        // rather than storing husks.
        themePrimaryColor: themePrimaryColor || undefined,
        themeLogoMediaId: themeLogoMediaId || undefined,
        // Theme tokens (#174 Step 5) — empty clears back to app.css
        // defaults, same as the D6 fields above.
        themeBackgroundColor: themeBackgroundColor || undefined,
        themeForegroundColor: themeForegroundColor || undefined,
        themeAccentColor: themeAccentColor || undefined,
        themeRadius: themeRadius || undefined,
        themeFontDisplay: themeFontDisplay || undefined,
        homepageHeroTitle:
          heroTitleEn || heroTitleTh
            ? {
                ...(heroTitleEn ? { en: heroTitleEn } : {}),
                ...(heroTitleTh ? { th: heroTitleTh } : {}),
              }
            : undefined,
        homepageHeroSubtitle:
          heroSubtitleEn || heroSubtitleTh
            ? {
                ...(heroSubtitleEn ? { en: heroSubtitleEn } : {}),
                ...(heroSubtitleTh ? { th: heroSubtitleTh } : {}),
              }
            : undefined,
      });
    } catch (err) {
      return fail(500, {
        error:
          err instanceof Error
            ? dbErrorMessage(err)
            : "Failed to save settings",
      });
    }

    if (platform?.env?.DB && locals.user) {
      await logAudit(
        platform.env.DB,
        locals.user.id,
        "settings.update",
        "site",
        {
          siteName,
          defaultLocale,
          supportedLocales: supported,
          // Enabling/disabling a plugin changes what the CMS exposes —
          // worth being able to answer "who turned the shop on?".
          enabledPlugins,
        },
      );
    }
    return { ok: true };
  },
};
