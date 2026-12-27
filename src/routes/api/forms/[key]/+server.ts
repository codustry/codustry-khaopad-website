import { background } from "$lib/server/background";
import { error, json } from "@sveltejs/kit";
import {
  HONEYPOT_FIELD,
  RATE_LIMIT_MAX_PER_WINDOW,
  RATE_LIMIT_WINDOW_SECONDS,
  requestIpHash,
  submissionLocale,
  successMessageFor,
  validateSubmission,
} from "$lib/server/forms";
import { TURNSTILE_FIELD, verifyTurnstile } from "$lib/server/turnstile";
import { logAudit } from "$lib/server/audit";
import { dispatchEvent } from "$lib/server/webhooks";
import {
  readNewsletterConfig,
  isProviderConfigured,
  sendEmail,
} from "$lib/server/newsletter";
import type { RequestHandler } from "./$types";

/** Escape a value for interpolation into notification-email HTML. */
function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/**
 * POST /api/forms/[key]
 *
 * Public form submission endpoint (v2.0a). Accepts multipart/form-data
 * or url-encoded; reads the form definition by key and validates the
 * payload. Spam defenses:
 *   - a honeypot field (`_hp`);
 *   - a per-IP-hash rate limit (3 submissions per minute per form),
 *     checked and inserted in one statement so a parallel burst can't
 *     all pass;
 *   - optional Cloudflare Turnstile: when the `TURNSTILE_SECRET_KEY`
 *     secret is set, the post must carry a valid `cf-turnstile-response`
 *     token (see $lib/server/turnstile.ts, docs/security.md).
 *
 * Consent: define a required checkbox field (e.g. `consent`) on the
 * form; a submission without it ticked is refused with 400, and the
 * stored row (value "on" + submitted_at) is the consent record.
 *
 * Returns:
 *   201 + { id, message } on success
 *   400 on validation error (including honeypot) or a missing/invalid
 *       Turnstile token
 *   404 when the form key doesn't exist
 *   410 when the form's `enabled` flag is off
 *   429 when the per-IP limit is reached
 *   503 when Turnstile is configured but siteverify is unreachable
 */
export const POST: RequestHandler = async ({
  request,
  params,
  platform,
  locals,
  getClientAddress,
}) => {
  const form = await locals.content.getFormByKey(params.key);
  if (!form) throw error(404, "Form not found");
  if (!form.enabled)
    throw error(410, "Form is no longer accepting submissions");

  // Parse the body. Forms are typically posted as
  // application/x-www-form-urlencoded; multipart works too.
  let payload: Record<string, FormDataEntryValue>;
  try {
    const fd = await request.formData();
    payload = Object.fromEntries(fd.entries());
  } catch {
    throw error(400, "Could not parse form body");
  }

  const validation = validateSubmission(form, payload);
  if (!validation.ok) {
    // We deliberately return 400 with the same shape for honeypot +
    // real validation errors. Bots learn nothing about which check
    // fired; humans see a useful message.
    throw error(400, validation.error);
  }

  // Optional bot check, before anything is stored.
  const turnstileSecret = platform?.env?.TURNSTILE_SECRET_KEY;
  if (turnstileSecret) {
    let remoteIp: string | undefined;
    try {
      remoteIp = getClientAddress() || undefined;
    } catch {
      // dev servers may not know the address
    }
    const check = await verifyTurnstile(
      turnstileSecret,
      payload[TURNSTILE_FIELD],
      remoteIp,
    );
    if (!check.ok) {
      if (check.reason === "unavailable") {
        throw error(503, "Verification is unavailable. Please try again.");
      }
      throw error(400, "Verification failed. Please try again.");
    }
  }

  // Per-IP rate limit. Hash the IP (keyed, see hashIp) so we can match
  // without storing the raw value. Best-effort: a missing client address
  // skips the limit (Cloudflare always supplies one in production).
  const ipHash = await requestIpHash(
    getClientAddress,
    platform?.env?.BETTER_AUTH_SECRET,
  );
  const submission = await locals.content.createFormSubmissionWithinLimit(
    {
      formId: form.id,
      data: validation.data,
      ipHash,
    },
    {
      max: RATE_LIMIT_MAX_PER_WINDOW,
      windowSeconds: RATE_LIMIT_WINDOW_SECONDS,
    },
  );
  if (!submission) {
    throw error(429, "Too many submissions. Please try again in a minute.");
  }

  if (platform?.env?.DB) {
    // Audit-log every submission so the editor's audit feed surfaces
    // form activity alongside content events. Best-effort.
    await logAudit(
      platform.env.DB,
      // No actor — public submission. We pass null so the FK doesn't
      // resolve to a real user; the audit row's userId is nullable
      // (ON DELETE SET NULL).
      null,
      "form.submit",
      submission.id,
      { formKey: form.key, formLabel: form.label },
    );
  }

  // Site extension: email the submission to the operator via Resend.
  // Reuses the newsletter provider config (`newsletter.resendKey` +
  // `newsletter.senderAddress`); the recipient comes from the
  // `forms.notifyTo` setting. Best-effort — a failed send never
  // fails the submission (it's already stored in D1).
  void (async () => {
    try {
      const settings = await locals.content.getSettings();
      const notifyTo = settings["forms.notifyTo"] as string | undefined;
      const cfg = readNewsletterConfig(settings);
      if (!notifyTo || !isProviderConfigured(cfg)) return;
      const rows = Object.entries(validation.data)
        .map(
          ([k, v]) =>
            `<tr><td style="padding:6px 12px 6px 0;color:#666;vertical-align:top">${escapeHtml(k)}</td><td style="padding:6px 0">${escapeHtml(v).replaceAll("\n", "<br>")}</td></tr>`,
        )
        .join("");
      await sendEmail(cfg, {
        to: notifyTo,
        subject: `[${form.label}] New submission`,
        html: `<p>New <strong>${escapeHtml(form.label)}</strong> submission on codustry.com:</p><table>${rows}</table><p style="color:#999;font-size:12px">Submission ${submission.id} — also stored in the CMS.</p>`,
        text: Object.entries(validation.data)
          .map(([k, v]) => `${k}: ${v}`)
          .join("\n"),
      });
    } catch {
      // Never let notification failures affect the response.
    }
  })();

  // v2.0d: fan out the form.submit event. Receivers get the
  // submission id + form key + the data payload so they can route
  // (e.g. CRM ingest, Slack notification, etc.).
  background(
    platform,
    dispatchEvent(locals.content, {
      event: "form.submit",
      payload: {
        submissionId: submission.id,
        formKey: form.key,
        formLabel: form.label,
        data: validation.data,
      },
    }),
  );

  return json(
    {
      ok: true,
      id: submission.id,
      message: successMessageFor(
        form.successMessages,
        submissionLocale(
          payload,
          request.headers.get("referer"),
          locals.locale,
        ),
      ),
    },
    { status: 201 },
  );
};

// Keep TS happy when the import is otherwise tree-shaken.
void HONEYPOT_FIELD;
