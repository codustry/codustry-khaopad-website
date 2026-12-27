/**
 * Translated labels, help and group headings for the managed secrets.
 *
 * `$lib/server/secrets/registry.ts` keeps English text for logs and
 * tests; the page shows these instead. A secret added to the registry
 * without an entry here falls back to the registry's English text, and
 * `secret-text.node.test.ts` fails until it gets one.
 */
import * as m from "$lib/paraglide/messages";

type Msg = () => string;

export const SECRET_TEXT: Record<string, { label: Msg; help: Msg }> = {
  BEAM_MERCHANT_ID: {
    label: m.admin_secret_beam_merchant_id_label,
    help: m.admin_secret_beam_merchant_id_help,
  },
  BEAM_API_KEY: {
    label: m.admin_secret_beam_api_key_label,
    help: m.admin_secret_beam_api_key_help,
  },
  BEAM_WEBHOOK_SECRET: {
    label: m.admin_secret_beam_webhook_secret_label,
    help: m.admin_secret_beam_webhook_secret_help,
  },
  STRIPE_SECRET_KEY: {
    label: m.admin_secret_stripe_secret_key_label,
    help: m.admin_secret_stripe_secret_key_help,
  },
  STRIPE_WEBHOOK_SECRET: {
    label: m.admin_secret_stripe_webhook_secret_label,
    help: m.admin_secret_stripe_webhook_secret_help,
  },
  SLIP_VERIFY_PROVIDER: {
    label: m.admin_secret_slip_verify_provider_label,
    help: m.admin_secret_slip_verify_provider_help,
  },
  SLIP_VERIFY_API_KEY: {
    label: m.admin_secret_slip_verify_api_key_label,
    help: m.admin_secret_slip_verify_api_key_help,
  },
  SLIP_VERIFY_BRANCH_ID: {
    label: m.admin_secret_slip_verify_branch_id_label,
    help: m.admin_secret_slip_verify_branch_id_help,
  },
  TONBAB_API_KEY: {
    label: m.admin_secret_tonbab_api_key_label,
    help: m.admin_secret_tonbab_api_key_help,
  },
  TONBAB_WEBHOOK_SECRET: {
    label: m.admin_secret_tonbab_webhook_secret_label,
    help: m.admin_secret_tonbab_webhook_secret_help,
  },
  TONBAB_INBOUND_SECRET: {
    label: m.admin_secret_tonbab_inbound_secret_label,
    help: m.admin_secret_tonbab_inbound_secret_help,
  },
  TONBAB_PROMOTIONS_TOKEN: {
    label: m.admin_secret_tonbab_promotions_token_label,
    help: m.admin_secret_tonbab_promotions_token_help,
  },
  RESEND_API_KEY: {
    label: m.admin_secret_resend_api_key_label,
    help: m.admin_secret_resend_api_key_help,
  },
  RESEND_FROM: {
    label: m.admin_secret_resend_from_label,
    help: m.admin_secret_resend_from_help,
  },
};

export const SECRET_GROUP_TEXT: Record<string, Msg> = {
  "Payments — BeamCheckout": m.admin_secret_group_beam,
  "Payments — Stripe": m.admin_secret_group_stripe,
  "Payments — Slip verification": m.admin_secret_group_slip,
  "Tonbab sync": m.admin_secret_group_tonbab,
  "Email — Resend": m.admin_secret_group_resend,
};

export function secretLabel(def: { key: string; label: string }): string {
  return SECRET_TEXT[def.key]?.label() ?? def.label;
}

export function secretHelp(def: { key: string; help: string }): string {
  return SECRET_TEXT[def.key]?.help() ?? def.help;
}

export function secretGroup(name: string): string {
  return SECRET_GROUP_TEXT[name]?.() ?? name;
}
