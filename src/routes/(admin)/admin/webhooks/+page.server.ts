import { error, fail, redirect } from "@sveltejs/kit";
import { canManageUsers } from "$lib/server/auth/permissions";
import { logAudit } from "$lib/server/audit";
import {
  listKnownWebhookEvents,
  type WebhookEvent,
} from "$lib/server/content/types";
import { dev } from "$app/environment";
import { siteHostsFrom, validateWebhookUrl } from "$lib/server/webhooks/url";
import { redeliver } from "$lib/server/webhooks";
import type { Actions, PageServerLoad } from "./$types";

/** Same rules for create and update (update used to skip them). */
function checkUrl(
  raw: string,
  requestUrl: URL,
  env: App.Platform["env"] | undefined,
) {
  return validateWebhookUrl(raw, {
    allowHttp: dev,
    siteHosts: siteHostsFrom(requestUrl, env),
  });
}

/**
 * `/admin/webhooks` — admin+ only. Lists registered webhooks. Creating
 * one shows the secret once at create time; the operator must save it
 * (we hash with the same secret in the dispatcher's HMAC, but the
 * stored secret stays visible in the CMS for verification — webhooks
 * aren't quite as sensitive as API keys, since the receiver chooses
 * to consume the URL).
 */
export const load: PageServerLoad = async ({ locals, url }) => {
  if (!locals.user) throw redirect(302, "/admin/login");
  if (!canManageUsers(locals.user)) {
    throw error(403, "Only admins can manage webhooks.");
  }
  const webhooks = await locals.content.listWebhooks();
  // Delivery log (#113): newest first; `?deliveries=problems` shows only
  // the ones that need an operator (failed and dead).
  const problemsOnly = url.searchParams.get("deliveries") === "problems";
  const deliveries = (
    await locals.content.listRecentWebhookDeliveries({
      limit: 50,
      statuses: problemsOnly ? ["failed", "dead"] : undefined,
    })
  ).map((d) => ({
    // No payload: it can carry customer data and the list does not need it.
    id: d.id,
    webhookId: d.webhookId,
    event: d.event,
    eventId: d.eventId,
    status: d.status,
    attempt: d.attempt,
    responseStatus: d.responseStatus,
    responseExcerpt: d.responseExcerpt,
    nextAttemptAt: d.nextAttemptAt,
    createdAt: d.createdAt,
    updatedAt: d.updatedAt,
  }));
  return {
    webhooks,
    knownEvents: listKnownWebhookEvents(),
    deliveries,
    problemsOnly,
  };
};

function parseEvents(form: FormData): WebhookEvent[] {
  const known = new Set(listKnownWebhookEvents());
  return form
    .getAll("events")
    .map((v) => String(v))
    .filter((v): v is WebhookEvent => known.has(v));
}

export const actions: Actions = {
  create: async ({ request, locals, platform, url: requestUrl }) => {
    if (!locals.user) throw redirect(302, "/admin/login");
    if (!canManageUsers(locals.user)) return fail(403, { error: "Forbidden" });
    const fd = await request.formData();
    const label = String(fd.get("label") ?? "").trim();
    const url = String(fd.get("url") ?? "").trim();
    const events = parseEvents(fd);
    const enabled = fd.get("enabled") !== "off";
    if (!label || !url) {
      return fail(400, { error: "Label and URL are required." });
    }
    const checked = checkUrl(url, requestUrl, platform?.env);
    if (!checked.ok) return fail(400, { error: checked.error });
    if (events.length === 0) {
      return fail(400, { error: "Pick at least one event." });
    }
    const webhook = await locals.content.createWebhook({
      label,
      url,
      events,
      enabled,
      createdBy: locals.user.id,
    });
    if (platform?.env?.DB) {
      await logAudit(
        platform.env.DB,
        locals.user.id,
        "settings.update",
        webhook.id,
        { kind: "webhook.create", url },
      );
    }
    return { ok: true, webhookId: webhook.id };
  },

  update: async ({ request, locals, platform, url: requestUrl }) => {
    if (!locals.user) throw redirect(302, "/admin/login");
    if (!canManageUsers(locals.user)) return fail(403, { error: "Forbidden" });
    const fd = await request.formData();
    const id = String(fd.get("id") ?? "").trim();
    const label = String(fd.get("label") ?? "").trim();
    const url = String(fd.get("url") ?? "").trim();
    const events = parseEvents(fd);
    const enabled = fd.get("enabled") !== "off";
    if (!id || !label || !url) {
      return fail(400, { error: "Missing required fields." });
    }
    const checked = checkUrl(url, requestUrl, platform?.env);
    if (!checked.ok) return fail(400, { error: checked.error });
    if (events.length === 0) {
      return fail(400, { error: "Pick at least one event." });
    }
    await locals.content.updateWebhook(id, { label, url, events, enabled });
    if (platform?.env?.DB) {
      await logAudit(platform.env.DB, locals.user.id, "settings.update", id, {
        kind: "webhook.update",
        url,
      });
    }
    return { ok: true };
  },

  rotate: async ({ request, locals, platform }) => {
    if (!locals.user) throw redirect(302, "/admin/login");
    if (!canManageUsers(locals.user)) return fail(403, { error: "Forbidden" });
    const fd = await request.formData();
    const id = String(fd.get("id") ?? "").trim();
    if (!id) return fail(400, { error: "Missing id" });
    await locals.content.rotateWebhookSecret(id);
    if (platform?.env?.DB) {
      await logAudit(platform.env.DB, locals.user.id, "settings.update", id, {
        kind: "webhook.rotate_secret",
      });
    }
    return { ok: true };
  },

  /** Redeliver a succeeded delivery, or retry a failed/dead one now. */
  redeliver: async ({ request, locals, platform }) => {
    if (!locals.user) throw redirect(302, "/admin/login");
    if (!canManageUsers(locals.user)) return fail(403, { error: "Forbidden" });
    const fd = await request.formData();
    const id = String(fd.get("id") ?? "").trim();
    if (!id) return fail(400, { error: "Missing id" });
    const result = await redeliver(locals.content, id);
    if (!result.ok) {
      return result.reason === "not_found"
        ? fail(404, { error: "Delivery not found." })
        : fail(409, { error: "This delivery is already queued." });
    }
    if (platform?.env?.DB) {
      await logAudit(platform.env.DB, locals.user.id, "settings.update", id, {
        kind: "webhook.redeliver",
        deliveryId: result.deliveryId,
        status: result.status,
      });
    }
    return { ok: true, redelivered: result.status };
  },

  delete: async ({ request, locals, platform }) => {
    if (!locals.user) throw redirect(302, "/admin/login");
    if (!canManageUsers(locals.user)) return fail(403, { error: "Forbidden" });
    const fd = await request.formData();
    const id = String(fd.get("id") ?? "").trim();
    if (!id) return fail(400, { error: "Missing id" });
    await locals.content.deleteWebhook(id);
    if (platform?.env?.DB) {
      await logAudit(platform.env.DB, locals.user.id, "settings.update", id, {
        kind: "webhook.delete",
      });
    }
    return { ok: true };
  },
};
