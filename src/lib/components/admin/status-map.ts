/**
 * One map from a stored status to a human label and a badge tone.
 *
 * Before this, pages printed the raw database value ("active",
 * "pending", "paid"), each page picked its own colours, and the same
 * word meant different things on adjacent rows (a lowercase order
 * "paid" next to a Title Case payment "Paid"). Every status badge now
 * goes through `statusLabel()` / `statusTone()`, so the label is a
 * message key (translated) and the tone is decided once.
 *
 * Tone rules (Polaris):
 * - `draft` is neutral, not amber: a draft is a normal state, not a
 *   problem to look at.
 * - `refunded` is neutral, not red: a refund is a completed operation,
 *   not an error.
 * - attention (amber) is for "someone should act": payment pending,
 *   unfulfilled, awaiting moderation, a credential not set.
 *
 * Each entry carries its message key as well as the message function,
 * so a node test can check the map against messages/*.json.
 */
import * as m from "$lib/paraglide/messages";

export type BadgeTone =
  "neutral" | "info" | "success" | "attention" | "warning" | "critical";

/** Progress dot for staged states (Polaris: incomplete / partial / complete). */
export type BadgeProgress = "incomplete" | "partial" | "complete";

export type StatusDomain =
  | "content"
  | "product"
  | "payment"
  | "fulfillment"
  | "order"
  | "return"
  | "discount"
  | "moderation"
  | "credential"
  | "subscriber"
  | "submission";

export type StatusEntry = {
  /** Key in messages/*.json (checked against `label` by the test). */
  key: string;
  /**
   * The message function itself. Static references, not `m[key]`:
   * indexing the namespace by a variable would pull every message into
   * the admin bundle.
   */
  label: () => string;
  tone: BadgeTone;
  progress?: BadgeProgress;
};

export const STATUS_MAP: Record<StatusDomain, Record<string, StatusEntry>> = {
  content: {
    draft: { key: "status_draft", label: m.status_draft, tone: "neutral" },
    scheduled: {
      key: "status_scheduled",
      label: m.status_scheduled,
      tone: "info",
    },
    published: {
      key: "status_published",
      label: m.status_published,
      tone: "success",
    },
    archived: {
      key: "status_archived",
      label: m.status_archived,
      tone: "neutral",
    },
  },
  product: {
    active: { key: "status_active", label: m.status_active, tone: "success" },
    draft: { key: "status_draft", label: m.status_draft, tone: "neutral" },
    archived: {
      key: "status_archived",
      label: m.status_archived,
      tone: "neutral",
    },
  },
  payment: {
    pending: {
      key: "status_payment_pending",
      label: m.status_payment_pending,
      tone: "attention",
    },
    paid: {
      key: "status_paid",
      label: m.status_paid,
      tone: "neutral",
      progress: "complete",
    },
    partially_refunded: {
      key: "status_partially_refunded",
      label: m.status_partially_refunded,
      tone: "neutral",
      progress: "partial",
    },
    refunded: {
      key: "status_refunded",
      label: m.status_refunded,
      tone: "neutral",
    },
    cancelled: {
      key: "status_voided",
      label: m.status_voided,
      tone: "neutral",
    },
  },
  fulfillment: {
    unfulfilled: {
      key: "status_unfulfilled",
      label: m.status_unfulfilled,
      tone: "attention",
      progress: "incomplete",
    },
    fulfilled: {
      key: "status_fulfilled",
      label: m.status_fulfilled,
      tone: "neutral",
      progress: "complete",
    },
    delivered: {
      key: "status_delivered",
      label: m.status_delivered,
      tone: "success",
    },
  },
  // The legacy single-axis order status (#109). Kept so older screens
  // that still show it get the same words as the two axes above.
  order: {
    pending: {
      key: "status_payment_pending",
      label: m.status_payment_pending,
      tone: "attention",
    },
    paid: { key: "status_paid", label: m.status_paid, tone: "neutral" },
    fulfilled: {
      key: "status_fulfilled",
      label: m.status_fulfilled,
      tone: "neutral",
    },
    delivered: {
      key: "status_delivered",
      label: m.status_delivered,
      tone: "success",
    },
    refunded: {
      key: "status_refunded",
      label: m.status_refunded,
      tone: "neutral",
    },
    cancelled: {
      key: "status_cancelled",
      label: m.status_cancelled,
      tone: "neutral",
    },
  },
  // Return requests (#109's third axis). Every state is "someone is
  // working on it" until resolved, so only `requested` asks for action.
  return: {
    requested: {
      key: "status_return_requested",
      label: m.status_return_requested,
      tone: "attention",
    },
    approved: {
      key: "status_return_approved",
      label: m.status_return_approved,
      tone: "info",
    },
    received: {
      key: "status_return_received",
      label: m.status_return_received,
      tone: "info",
    },
    resolved: {
      key: "status_return_resolved",
      label: m.status_return_resolved,
      tone: "neutral",
    },
    // Per-request states (shop_return_requests.state) share the axis.
    refunded: {
      key: "status_refunded",
      label: m.status_refunded,
      tone: "neutral",
    },
    rejected: {
      key: "status_rejected",
      label: m.status_rejected,
      tone: "neutral",
    },
  },
  // Discount codes store a boolean; the screen passes "active" or
  // "disabled". Scheduled / expired join when the index gains dates.
  discount: {
    active: { key: "status_active", label: m.status_active, tone: "success" },
    disabled: {
      key: "status_disabled",
      label: m.status_disabled,
      tone: "neutral",
    },
  },
  subscriber: {
    active: {
      key: "status_subscribed",
      label: m.status_subscribed,
      tone: "success",
    },
    pending: {
      key: "status_awaiting_confirmation",
      label: m.status_awaiting_confirmation,
      tone: "attention",
    },
    unsubscribed: {
      key: "status_unsubscribed",
      label: m.status_unsubscribed,
      tone: "neutral",
    },
  },
  submission: {
    new: {
      key: "admin_submission_status_new",
      label: m.admin_submission_status_new,
      tone: "info",
    },
    read: {
      key: "admin_submission_status_read",
      label: m.admin_submission_status_read,
      tone: "neutral",
    },
    spam: { key: "status_spam", label: m.status_spam, tone: "critical" },
    archived: {
      key: "status_archived",
      label: m.status_archived,
      tone: "neutral",
    },
  },
  moderation: {
    pending: {
      key: "status_pending",
      label: m.status_pending,
      tone: "attention",
    },
    approved: {
      key: "status_approved",
      label: m.status_approved,
      tone: "success",
    },
    rejected: {
      key: "status_rejected",
      label: m.status_rejected,
      tone: "critical",
    },
    spam: { key: "status_spam", label: m.status_spam, tone: "critical" },
    archived: {
      key: "status_archived",
      label: m.status_archived,
      tone: "neutral",
    },
  },
  credential: {
    not_set: {
      key: "status_not_set",
      label: m.status_not_set,
      tone: "attention",
    },
    set: { key: "status_set", label: m.status_set, tone: "success" },
  },
};

export function statusEntry(
  domain: StatusDomain,
  value: string,
): StatusEntry | undefined {
  return STATUS_MAP[domain]?.[value.toLowerCase()];
}

/**
 * "partially_refunded" → "Partially refunded". Only for values the map
 * has never seen (a plugin's own status): better than printing the
 * snake_case key, and still obviously untranslated in review.
 */
export function humanizeStatus(value: string): string {
  const words = value.replace(/[_-]+/g, " ").trim().toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function statusLabel(domain: StatusDomain, value: string): string {
  const entry = statusEntry(domain, value);
  return entry ? entry.label() : humanizeStatus(value);
}

export function statusTone(domain: StatusDomain, value: string): BadgeTone {
  return statusEntry(domain, value)?.tone ?? "neutral";
}

/**
 * Class strings per tone, built from the admin tone tokens in app.css.
 * Arbitrary-value utilities rather than named colours so the tones stay
 * scoped to `[data-surface="admin"]` and `@theme` (which the storefront
 * reads) is untouched.
 */
export const TONE_CLASSES: Record<BadgeTone, string> = {
  neutral:
    "bg-[color:var(--admin-neutral-subdued)] text-[color:var(--admin-neutral-text)]",
  info: "bg-[color:var(--admin-info-subdued)] text-[color:var(--admin-info-text)]",
  success:
    "bg-[color:var(--admin-success-subdued)] text-[color:var(--admin-success-text)]",
  attention:
    "bg-[color:var(--admin-attention-subdued)] text-[color:var(--admin-attention-text)]",
  warning:
    "bg-[color:var(--admin-warning-subdued)] text-[color:var(--admin-warning-text)]",
  critical:
    "bg-[color:var(--admin-critical-subdued)] text-[color:var(--admin-critical-text)]",
};

/** Strong colour per tone, for dots, icons and banner edges. */
export const TONE_STRONG: Record<BadgeTone, string> = {
  neutral: "text-[color:var(--admin-neutral)]",
  info: "text-[color:var(--admin-info)]",
  success: "text-[color:var(--admin-success)]",
  attention: "text-[color:var(--admin-attention)]",
  warning: "text-[color:var(--admin-warning)]",
  critical: "text-[color:var(--admin-critical)]",
};
