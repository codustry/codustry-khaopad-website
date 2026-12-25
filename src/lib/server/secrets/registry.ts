/**
 * Registry of secrets manageable from /admin/settings/secrets.
 *
 * ## What may live here
 *
 * A secret qualifies ONLY if it is read during a request that already has
 * `platform.env.DB` and has already resolved a session. That is what makes
 * a DB round-trip possible at the point of use.
 *
 * ## What may NOT, and why
 *
 * `BETTER_AUTH_SECRET` is deliberately excluded and must stay a Cloudflare
 * secret. Two independent reasons:
 *
 *  1. **Circular.** It is consumed in `authHook` (hooks.server.ts) to
 *     resolve the session on every request — before we know who the user
 *     is. Reading it from a table gated behind an authenticated admin page
 *     would require a session to fetch the secret that validates sessions.
 *
 *  2. **Privilege escalation.** It signs session cookies. Anything that can
 *     read it can mint a session for any user, including super_admin. A
 *     settings page that exposed it would turn "admin panel read" into
 *     "full account takeover".
 *
 * It is additionally the key-derivation root for encrypting everything in
 * this registry (see crypto.ts), so storing it beside the ciphertext it
 * protects would defeat the encryption entirely.
 *
 * `CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_ACCOUNT_ID` are likewise excluded:
 * they are deploy-time credentials used to create the Worker, so they
 * cannot live inside it.
 */

export type SecretDef = {
  /** Storage key, matching the env var name it overrides. */
  key: string;
  /** Human label for the admin form. */
  label: string;
  /** What it does and where to obtain it. */
  help: string;
  /**
   * Non-secret identifiers are shown in full rather than masked — masking
   * a value that is not confidential just makes it hard to verify.
   */
  sensitive: boolean;
  group: string;
};

export const MANAGED_SECRETS: readonly SecretDef[] = [
  {
    key: "BEAM_MERCHANT_ID",
    label: "Beam merchant ID",
    help: "REQUIRED. Beam authenticates with HTTP Basic auth as base64(merchantId:apiKey) — the merchant ID is the username, a separate credential from the API key. Without it every Beam request is rejected. Lighthouse dashboard → Developers.",
    // A public identifier, not a credential — shown in full so an admin
    // can verify it against the Lighthouse dashboard. Masking it would
    // only make a typo harder to spot.
    sensitive: false,
    group: "Payments — BeamCheckout",
  },
  {
    key: "BEAM_API_KEY",
    label: "Beam secret key",
    help: "Server-side API key used to create charges and issue refunds. Beam dashboard → Developers → API keys.",
    sensitive: true,
    group: "Payments — BeamCheckout",
  },
  {
    key: "BEAM_WEBHOOK_SECRET",
    label: "Beam webhook secret",
    help: "Verifies the HMAC signature on inbound Beam webhooks. Getting this wrong means paid orders are never confirmed.",
    sensitive: true,
    group: "Payments — BeamCheckout",
  },
  {
    key: "STRIPE_SECRET_KEY",
    label: "Stripe secret key",
    help: "Server-side key (sk_live_/sk_test_) used to create Checkout Sessions and issue refunds. Stripe dashboard → Developers → API keys. When set together with the webhook secret, card payments route to Stripe; PromptPay stays on Beam.",
    sensitive: true,
    group: "Payments — Stripe",
  },
  {
    key: "STRIPE_WEBHOOK_SECRET",
    label: "Stripe webhook signing secret",
    help: "Signing secret (whsec_...) for the /api/shop/webhook/stripe endpoint. Stripe dashboard → Developers → Webhooks. Getting this wrong means card-paid orders are never confirmed.",
    sensitive: true,
    group: "Payments — Stripe",
  },
  {
    key: "SLIP_VERIFY_PROVIDER",
    label: "Slip verification service",
    help: "Which service checks customers' transfer slips with the bank: `easyslip`, `thunder` or `slipok`. Leave unset and every slip waits for staff review. Turn uploads on under Shop → Payments.",
    // A service name, not a credential.
    sensitive: false,
    group: "Payments — Slip verification",
  },
  {
    key: "SLIP_VERIFY_API_KEY",
    label: "Slip verification API key",
    help: "API key of the service above (EasySlip / Thunder: dashboard → API key; SlipOK: branch API key). Used server-side only, never sent to the browser. Each check may be billed by the service.",
    sensitive: true,
    group: "Payments — Slip verification",
  },
  {
    key: "SLIP_VERIFY_BRANCH_ID",
    label: "SlipOK branch ID",
    help: "SlipOK only: the branch ID in the API URL. Not needed for EasySlip or Thunder.",
    sensitive: false,
    group: "Payments — Slip verification",
  },
  {
    key: "TONBAB_API_KEY",
    label: "Tonbab API key",
    help: "Minted by Tonbab during pairing (Tonbab → Settings → Khao Pad sync). Authenticates future Khao Pad → Tonbab calls (catalog push, stock levels). Store-only for now — nothing reads it yet.",
    sensitive: true,
    group: "Tonbab sync",
  },
  {
    key: "TONBAB_WEBHOOK_SECRET",
    label: "Tonbab webhook secret",
    help: "Minted by Tonbab during pairing. Verifies the HMAC signature on inbound POS pushes to /api/sync/tonbab — same model as the Beam webhook secret. Without it the sync endpoint answers 503.",
    sensitive: true,
    group: "Tonbab sync",
  },
  {
    key: "TONBAB_INBOUND_SECRET",
    label: "Tonbab inbound secret (v2)",
    help: "Verifies the timestamped Tonbab-Signature header on inbound POS pushes to /api/sync/tonbab. Once this is stored and the older Tonbab webhook secret is removed, unsigned-timestamp (legacy) pushes are refused.",
    sensitive: true,
    group: "Tonbab sync",
  },
  {
    key: "TONBAB_PROMOTIONS_TOKEN",
    label: "Tonbab promotions token",
    help: "Issued by Tonbab when it activates the connection with a promotions API. Khao Pad sends it when it reserves, commits or releases a code that counts once across every sales channel. Without it those codes are refused at checkout.",
    sensitive: true,
    group: "Tonbab sync",
  },
  {
    key: "RESEND_API_KEY",
    label: "Resend API key",
    help: "Sends order receipts, abandoned-cart email, sign-in codes and admin password-reset links. Leave unset to disable transactional email — the shop degrades quietly rather than failing, and password reset silently sends nothing.",
    sensitive: true,
    group: "Email — Resend",
  },
  {
    key: "RESEND_FROM",
    label: "Resend sender identity",
    help: "The From header for outbound mail, e.g. `Your Site <no-reply@yourdomain.com>`. Must be a domain verified in YOUR Resend account. Leave unset and password-reset mail falls back to the Codustry identity, which only works on Codustry's own Resend account — every fork should set its own.",
    // The From header is public on every email it sends; masking it would
    // only make a typo harder to spot.
    sensitive: false,
    group: "Email — Resend",
  },
] as const;

const MANAGED_KEYS = new Set(MANAGED_SECRETS.map((s) => s.key));

/**
 * Guard for the write path. Without this, a crafted form POST could write
 * an arbitrary key into the secrets table — including one that shadows an
 * env var this registry deliberately refuses to manage.
 */
export function isManagedSecret(key: string): boolean {
  return MANAGED_KEYS.has(key);
}

/** Registry entries grouped for rendering, preserving declaration order. */
export function secretsByGroup(): Map<string, SecretDef[]> {
  const groups = new Map<string, SecretDef[]>();
  for (const def of MANAGED_SECRETS) {
    const list = groups.get(def.group);
    if (list) list.push(def);
    else groups.set(def.group, [def]);
  }
  return groups;
}
