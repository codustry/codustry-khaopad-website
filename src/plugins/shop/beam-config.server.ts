/**
 * Server-only resolution of BeamCheckout credentials.
 *
 * ## Why this is a separate `.server.ts` file
 *
 * `src/plugins/shop/index.ts` is reachable from the browser bundle:
 *
 *   admin/+layout.svelte → Sidebar.svelte → sidebar-nav.ts
 *     → plugins/registrations.ts → plugins/shop/index.ts
 *
 * That chain exists because plugins contribute sidebar entries, which must
 * render on the client after hydration. Importing the secrets service from
 * `index.ts` therefore pulls decryption code — and the HKDF derivation from
 * BETTER_AUTH_SECRET — toward the client bundle. SvelteKit's
 * `vite-plugin-sveltekit-guard` correctly refuses to build that, and it is
 * right to: it is exactly the leak this feature must not introduce.
 *
 * Keeping resolution here, imported only from server-side request handlers,
 * means the browser graph never reaches it.
 *
 * ## Why resolve per-request rather than once at plugin init
 *
 * Secrets are now runtime-editable from /admin/settings/secrets. A provider
 * constructed once during `onInit` would capture whatever key existed at
 * boot and keep using it after an admin rotates it — silently charging
 * against a revoked key until the isolate recycled. Resolving at the point
 * of use costs one indexed primary-key lookup and is always current.
 */
import {
  diagnoseSecrets,
  getSecrets,
  unreadLookalikes,
} from "$lib/server/secrets/service";
import { BeamPaymentProvider } from "./beam";
import { StripePaymentProvider } from "./stripe";
import { getPaymentProvider, type PaymentProvider } from "./payment";
import {
  MANUAL_PROVIDER,
  ManualPaymentProvider,
  PROMPTPAY_DIRECT,
  PromptpayDirectProvider,
  promptpayDirectProblem,
} from "./promptpay-direct";
import { readPromptpayDirectSettings } from "./promptpay-direct.server";
import { COD_METHOD, COD_PROVIDER, CodPaymentProvider } from "./cod";

type BeamEnv = Record<string, unknown> & {
  DB: D1Database;
  BEAM_BASE_URL?: string;
  STRIPE_BASE_URL?: string;
};

/**
 * Build a Beam provider from the currently-effective credentials, or null
 * when unconfigured.
 *
 * Null rather than throw: the shop still serves catalog and cart without
 * payment credentials, and checkout surfaces a purposeful 503 instead of
 * every page 500-ing.
 */
export async function resolveBeamProvider(
  env: BeamEnv,
): Promise<PaymentProvider | null> {
  const resolved = await getSecrets(env, [
    "BEAM_MERCHANT_ID",
    "BEAM_API_KEY",
    "BEAM_WEBHOOK_SECRET",
  ]);
  const merchantId = resolved.BEAM_MERCHANT_ID;
  const apiKey = resolved.BEAM_API_KEY;
  const webhookSecret = resolved.BEAM_WEBHOOK_SECRET;
  // All three are required: merchantId is the HTTP Basic username, so a
  // provider built without it would 401 on every call.
  if (!merchantId || !apiKey || !webhookSecret) return null;

  return new BeamPaymentProvider({
    merchantId,
    apiKey,
    webhookSecret,
    baseUrl: env.BEAM_BASE_URL,
  });
}

/**
 * Build a Stripe provider from the currently-effective credentials, or
 * null when unconfigured. `getSecrets` resolves env vars first, then
 * DB-stored values from /admin/settings/secrets — same as Beam.
 */
export async function resolveStripeProvider(
  env: BeamEnv,
): Promise<PaymentProvider | null> {
  const resolved = await getSecrets(env, [
    "STRIPE_SECRET_KEY",
    "STRIPE_WEBHOOK_SECRET",
  ]);
  const secretKey = resolved.STRIPE_SECRET_KEY;
  const webhookSecret = resolved.STRIPE_WEBHOOK_SECRET;
  // Both required: a provider that can charge but not verify webhooks
  // would take money and never confirm orders.
  if (!secretKey || !webhookSecret) return null;

  return new StripePaymentProvider({
    secretKey,
    webhookSecret,
    baseUrl: env.STRIPE_BASE_URL,
  });
}

/**
 * Get a payment provider for a request, preferring one registered from env
 * at plugin init and falling back to DB-stored credentials.
 *
 * The two paths exist because env credentials are registered eagerly in
 * `onInit` (cheap, no DB round-trip) while DB credentials cannot be — see
 * the module comment above. Callers on the server should use this rather
 * than `getPaymentProvider` directly, or a site configured purely through
 * the admin UI would report "no payment provider" despite being set up.
 */
export async function resolveProviderForRequest(
  env: BeamEnv,
  name: string,
): Promise<PaymentProvider | null> {
  const registered = getPaymentProvider(name);
  if (registered) return registered;
  if (name === "beam") return resolveBeamProvider(env);
  if (name === "stripe") return resolveStripeProvider(env);
  // Offline rails: always resolvable so refunds of existing orders work
  // even after the method is switched off (they never move money).
  if (name === PROMPTPAY_DIRECT) {
    return new PromptpayDirectProvider(
      await readPromptpayDirectSettings(env.DB),
    );
  }
  if (name === MANUAL_PROVIDER) return new ManualPaymentProvider();
  if (name === COD_PROVIDER) return new CodPaymentProvider();
  return null;
}

/**
 * Per-METHOD provider routing (#160 E-3). The customer's chosen method
 * decides the provider, not a global setting:
 *
 *   - 'promptpay' → Beam (in-page QR / hosted link — Thai rails).
 *   - 'card'      → Stripe WHEN its keys are configured; otherwise the
 *     Beam hosted link, which serves card too — an install that never
 *     configured Stripe behaves exactly as before this change.
 *   - anything else / no method → Beam hosted link (today's default).
 *
 * Returns null only when NO provider is configured at all.
 */
export async function resolveProviderForMethod(
  env: BeamEnv,
  method: string | undefined,
): Promise<PaymentProvider | null> {
  // Direct PromptPay only when the owner switched it on with a valid ID
  // and account name; never a silent fallback to a gateway (the buyer
  // chose a bank transfer, not a card page).
  // Cash on delivery is chosen at checkout/start (the fee is part of the
  // total); /pay only re-confirms a COD order. Never a gateway.
  if (method === COD_METHOD) return new CodPaymentProvider();
  if (method === PROMPTPAY_DIRECT) {
    const settings = await readPromptpayDirectSettings(env.DB);
    return promptpayDirectProblem(settings)
      ? null
      : new PromptpayDirectProvider(settings);
  }
  if (method === "card") {
    const stripe = await resolveProviderForRequest(env, "stripe");
    if (stripe) return stripe;
  }
  return resolveProviderForRequest(env, "beam");
}

/**
 * Which gateway-backed checkout methods can actually take a payment right
 * now. The storefront offers only these (v5.1 SF-01): listing PromptPay QR
 * on a shop that never configured Beam made the DEFAULT choice fail after
 * the order was already created.
 *
 *   - promptpay: needs Beam (the in-page QR / hosted link).
 *   - card:      Stripe, or Beam's hosted link as the fallback.
 *
 * Direct PromptPay and cash on delivery are offline rails with their own
 * settings; the checkout loader checks those separately.
 */
export async function availableGatewayMethods(
  env: BeamEnv,
): Promise<{ promptpay: boolean; card: boolean }> {
  const [beam, stripe] = await Promise.all([
    resolveProviderForRequest(env, "beam").catch(() => null),
    resolveProviderForRequest(env, "stripe").catch(() => null),
  ]);
  return { promptpay: beam !== null, card: beam !== null || stripe !== null };
}

/**
 * What a SHOPPER sees when no provider can take the payment. The detailed
 * diagnosis (secret names, the admin path) is for the operator's logs and
 * the admin payment-health card, never the storefront (v5.1 SF-01).
 */
export const PUBLIC_PROVIDER_UNAVAILABLE_MESSAGE =
  "This payment method is not available right now. Please choose another one.";

const PROVIDER_KEYS = {
  beam: ["BEAM_MERCHANT_ID", "BEAM_API_KEY", "BEAM_WEBHOOK_SECRET"],
  stripe: ["STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET"],
} as const;

/**
 * Why a provider could not be built — key NAMES only, never values
 * (#216). Beam is always included: it is the fallback for every method,
 * so when Stripe is the one attempted, Beam failed too.
 */
export async function diagnoseProviderConfig(
  env: BeamEnv,
  attempted: string,
): Promise<{ missing: string[]; undecryptable: string[]; unread: string[] }> {
  const keys: string[] = [
    ...(attempted === "stripe" ? PROVIDER_KEYS.stripe : []),
    ...PROVIDER_KEYS.beam,
  ];
  const states = await diagnoseSecrets(env, keys);
  return {
    missing: states.filter((s) => s.state === "missing").map((s) => s.key),
    undecryptable: states
      .filter((s) => s.state === "undecryptable")
      .map((s) => s.key),
    // The base-URL overrides are read too — not secrets, but not
    // lookalikes either.
    unread: unreadLookalikes(env, [
      ...keys,
      "BEAM_BASE_URL",
      "STRIPE_BASE_URL",
    ]),
  };
}

/** The 503 message for an unconfigured provider. Pure, for tests. */
export function providerConfigMessage(
  attempted: string,
  method: string | undefined,
  d: { missing: string[]; undecryptable: string[]; unread: string[] },
): string {
  const parts = [
    `Payment provider '${attempted}' is not configured${
      method ? ` for method '${method}'` : ""
    }.`,
  ];
  if (d.missing.length) parts.push(`Not set: ${d.missing.join(", ")}.`);
  if (d.undecryptable.length) {
    parts.push(
      `Saved but cannot be decrypted (was BETTER_AUTH_SECRET changed after saving?): ${d.undecryptable.join(", ")} — re-enter ${
        d.undecryptable.length === 1 ? "it" : "them"
      }.`,
    );
  }
  if (d.unread.length) {
    parts.push(
      `Set but not read by Khao Pad (check the name): ${d.unread.join(", ")}.`,
    );
  }
  parts.push(
    "Enter credentials at /admin/settings/secrets (takes effect immediately), or set them as Worker secrets.",
  );
  return parts.join(" ");
}
