/** Labels and badge tones shared by the Apps & channels screens. */
import * as m from "$lib/paraglide/messages";
import type { BadgeTone } from "$lib/components/admin";

export const CONNECTOR_STATUS: Record<
  string,
  { label: () => string; tone: BadgeTone }
> = {
  not_connected: { label: m.admin_apps_status_not_connected, tone: "neutral" },
  pending: { label: m.admin_apps_status_pending, tone: "attention" },
  active: { label: m.admin_apps_status_active, tone: "success" },
  paused: { label: m.admin_apps_status_paused, tone: "warning" },
  error: { label: m.admin_apps_status_error, tone: "critical" },
  disconnected: { label: m.admin_apps_status_disconnected, tone: "neutral" },
};

export const JOB_STATUS: Record<
  string,
  { label: () => string; tone: BadgeTone }
> = {
  queued: { label: m.admin_apps_job_queued, tone: "info" },
  running: { label: m.admin_apps_job_running, tone: "info" },
  succeeded: { label: m.admin_apps_job_succeeded, tone: "success" },
  failed: { label: m.admin_apps_job_failed, tone: "critical" },
  dead: { label: m.admin_apps_job_dead, tone: "critical" },
  cancelled: { label: m.admin_apps_job_cancelled, tone: "neutral" },
};

export const CAPABILITY_LABEL: Record<string, () => string> = {
  "orders.import": m.admin_apps_cap_orders_import,
  "orders.export": m.admin_apps_cap_orders_export,
  "products.sync": m.admin_apps_cap_products_sync,
  "inventory.sync": m.admin_apps_cap_inventory_sync,
  "accounting.post": m.admin_apps_cap_accounting_post,
};

export function statusOf(map: typeof CONNECTOR_STATUS, key: string) {
  return map[key] ?? { label: () => key, tone: "neutral" as BadgeTone };
}

export function fmtTime(iso: string | null, locale: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(locale === "th" ? "th-TH" : "en-GB", {
    dateStyle: "medium",
    timeStyle: "short",
  });
}
