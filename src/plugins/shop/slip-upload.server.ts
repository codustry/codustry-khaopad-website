/**
 * Customer transfer-slip upload on the order page (PR 6), server side.
 * The checks themselves live in slip-service.server.ts; this module adds
 * what a PUBLIC upload needs on top:
 *
 *   - access: the caller already proved they may see the order
 *     (canViewOrder, same rules as the page);
 *   - the owner switched uploads on and private storage exists;
 *   - rate limits (each upload may cost a provider check): per IP,
 *     counted BEFORE the body is read (`precheckSlipUpload`), and per
 *     order, counted only after access is proven, so a stranger cannot
 *     use up a real buyer's uploads;
 *   - size and type limits before anything is stored;
 *   - a customer-safe view of the latest check: never the provider's
 *     findings, only "checking", "already used", "not accepted" (with
 *     the shop's message) or paid.
 *
 * CSRF: it is a SvelteKit form action, so the framework's origin check
 * applies to the multipart POST like any other form.
 */
import { and, desc, eq, isNull, max } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import {
  SHOP_RATE_LIMITS,
  clientIp,
  hitRateLimit,
  rateLimitStore,
  shopRateLimitsEnabled,
} from "$lib/server/shop/rate-limit";
import type { SettleContext } from "./beam-settle.server";
import {
  shopInventoryReservations,
  shopSlipChecks,
  type ShopOrder,
} from "./schema-cart";
import { SLIP_MAX_BYTES } from "./slip-settings";
import {
  readSlipSettings,
  slipBucket,
  slipEligible,
  submitSlip,
} from "./slip-service.server";

/** What the customer sees about their latest slip. */
export type CustomerSlipState =
  "checking" | "already_used" | "not_accepted" | "approved";

export type CustomerSlipView = {
  /** Uploads are on, storage is private, and the order takes a slip. */
  canUpload: boolean;
  latest: {
    state: CustomerSlipState;
    /** The shop's message, only for a slip it did not accept. */
    message: string | null;
    sentAt: string;
  } | null;
  /** Stock is held for this order until (ISO), or null. */
  payBy: string | null;
};

const STATE: Record<string, CustomerSlipState> = {
  needs_review: "checking",
  mismatch: "checking",
  duplicate: "already_used",
  rejected: "not_accepted",
  approved: "approved",
};

export async function customerSlipView(
  env: App.Platform["env"],
  order: Pick<ShopOrder, "id" | "status" | "financialStatus" | "providerName">,
): Promise<CustomerSlipView> {
  const db = drizzle(env.DB);
  const [settings, latest, hold] = await Promise.all([
    readSlipSettings(env.DB),
    db
      .select({
        status: shopSlipChecks.status,
        customerNote: shopSlipChecks.customerNote,
        createdAt: shopSlipChecks.createdAt,
      })
      .from(shopSlipChecks)
      .where(eq(shopSlipChecks.orderId, order.id))
      .orderBy(desc(shopSlipChecks.createdAt))
      .get()
      .catch(() => undefined),
    db
      .select({ until: max(shopInventoryReservations.expiresAt) })
      .from(shopInventoryReservations)
      .where(
        and(
          eq(shopInventoryReservations.orderId, order.id),
          isNull(shopInventoryReservations.releasedAt),
        ),
      )
      .get()
      .catch(() => undefined),
  ]);
  return {
    canUpload:
      settings.uploadsEnabled &&
      slipBucket(env) !== null &&
      slipEligible(order),
    latest: latest
      ? {
          state: STATE[latest.status] ?? "checking",
          message: latest.status === "rejected" ? latest.customerNote : null,
          sentAt: latest.createdAt,
        }
      : null,
    payBy: hold?.until ?? null,
  };
}

/** Multipart overhead allowed on top of the image itself. */
const BODY_SLACK_BYTES = 64 * 1024;

/**
 * Cheap checks before the multipart body is read: a declared size over
 * the limit (413) and the per-IP rate limit (429). Null = go ahead.
 */
export async function precheckSlipUpload(
  env: App.Platform["env"],
  request: Request,
): Promise<{ status: 413 | 429; code: "too_large" | "rate_limited" } | null> {
  const declared = Number(request.headers.get("content-length") ?? "");
  if (
    Number.isFinite(declared) &&
    declared > SLIP_MAX_BYTES + BODY_SLACK_BYTES
  ) {
    return { status: 413, code: "too_large" };
  }
  if (
    shopRateLimitsEnabled(env) &&
    !(await hitRateLimit(
      rateLimitStore(env),
      SHOP_RATE_LIMITS.slipUploadIp,
      clientIp(request),
    ))
  ) {
    return { status: 429, code: "rate_limited" };
  }
  return null;
}

export type UploadOutcome =
  | { ok: true; state: CustomerSlipState; paid: boolean }
  | {
      ok: false;
      status: 400 | 409 | 413 | 429 | 503;
      code:
        | "disabled"
        | "not_payable"
        | "rate_limited"
        | "missing_file"
        | "too_large"
        | "invalid_image"
        | "storage_unavailable"
        | "error";
    };

/**
 * Handle one customer upload. The caller has ALREADY run
 * `precheckSlipUpload` and verified access to `order` (canViewOrder).
 * `form` is the parsed multipart body.
 */
export async function handleCustomerSlipUpload(
  ctx: SettleContext,
  input: {
    order: ShopOrder;
    form: FormData;
  },
): Promise<UploadOutcome> {
  const { env } = ctx;
  const { order, form } = input;
  const settings = await readSlipSettings(env.DB);
  if (!settings.uploadsEnabled) {
    return { ok: false, status: 409, code: "disabled" };
  }
  if (!slipEligible(order)) {
    return { ok: false, status: 409, code: "not_payable" };
  }
  if (
    shopRateLimitsEnabled(env) &&
    !(await hitRateLimit(
      rateLimitStore(env),
      SHOP_RATE_LIMITS.slipUploadOrder,
      order.id,
    ))
  ) {
    return { ok: false, status: 429, code: "rate_limited" };
  }
  const file = form.get("slip");
  if (!(file instanceof File) || file.size === 0) {
    return { ok: false, status: 400, code: "missing_file" };
  }
  if (file.size > SLIP_MAX_BYTES) {
    return { ok: false, status: 413, code: "too_large" };
  }
  const qr = String(form.get("qr") ?? "").slice(0, 512);
  const res = await submitSlip(ctx, {
    order,
    source: "customer",
    image: { bytes: new Uint8Array(await file.arrayBuffer()) },
    qrText: qr,
    actorId: null,
  });
  if (!res.ok) {
    const map = {
      not_payable: [409, "not_payable"],
      storage_unavailable: [503, "storage_unavailable"],
      invalid_image: [400, "invalid_image"],
      too_large: [413, "too_large"],
      db: [503, "error"],
    } as const;
    const [status, code] = map[res.reason];
    return { ok: false, status, code };
  }
  return {
    ok: true,
    state: STATE[res.status] ?? "checking",
    paid: res.paymentRecorded === true,
  };
}
