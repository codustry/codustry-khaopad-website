/**
 * Transfer-slip checks for direct-PromptPay orders (0060), server side.
 * Pure rules: slip-check.ts. Providers: slip-verify.ts.
 *
 *   Submit  a slip image (+ the text of its QR, decoded in the browser)
 *           for a pending direct-PromptPay order. The image goes to
 *           PRIVATE R2 storage. The QR is parsed (`<bank>:<transRef>`);
 *           a ref already used on any order is a hard block, matched
 *           ignoring case and bank code (the QR text is client input).
 *           The provider's answer counts only for the ref the QR names. With a
 *           provider configured the transfer is looked up and judged
 *           against the order. The check is stored; when the provider
 *           confirmed everything (exact total, right receiver, date) and
 *           the owner switched auto-approve on, the payment is recorded
 *           at once. Everything else waits in the staff queue.
 *   Approve records the payment through the SAME path as the admin
 *           "Record payment" button: a `manual` ledger row (reference
 *           `slip:<bank>:<transRef>`) written in markPaid's batch, CAS on
 *           a pending order. The ledger id is derived from the check id,
 *           so a double approve, or an approve retried after a crash,
 *           records one payment. On an order that is no longer pending
 *           (paid another way, expired) staff may record the slip as
 *           unapplied money (refund due) instead; it never pays twice.
 *   Reject  keeps the order pending and stores a note the customer sees.
 *
 * Images are deleted after the retention period (cron sweep) or on
 * demand by staff. The provider's raw answer (payer name and account) is
 * never stored.
 */
import { drizzle } from "drizzle-orm/d1";
import { and, asc, desc, eq, inArray, isNotNull, lt, sql } from "drizzle-orm";
import { nanoid } from "nanoid";
import { getSecrets } from "$lib/server/secrets/service";
import { settleBeamPayment, type SettleContext } from "./beam-settle.server";
import { manualChargeId, recordUnapplied } from "./payment-ledger";
import { logPaymentEvent } from "./payment-events";
import { parseSlipQr } from "./promptpay";
import { PROMPTPAY_DIRECT } from "./promptpay-direct";
import { readPromptpayDirectSettings } from "./promptpay-direct.server";
import {
  shopOrders,
  shopPaymentTransactions,
  shopSlipChecks,
  type ShopOrder,
  type ShopSlipCheck,
} from "./schema-cart";
import {
  approvable,
  assessSlip,
  OPEN_SLIP_STATUSES,
  rejectable,
  slipLedgerRef,
  type ProviderAnswer,
} from "./slip-check";
import {
  DEFAULT_SLIP_SETTINGS,
  parseSlipSettings,
  SLIP_MAX_BYTES,
  SLIP_SETTINGS_KEY,
  sniffSlipImage,
  type SlipSettings,
} from "./slip-settings";
import {
  createSlipVerifier,
  verifySlip,
  type SlipVerifier,
} from "./slip-verify";
import { unappliedNote } from "./unapplied-reason";

type Env = App.Platform["env"];

// ─── Settings ───────────────────────────────────────────────

export async function readSlipSettings(d1: D1Database): Promise<SlipSettings> {
  try {
    const row = await d1
      .prepare(`SELECT value FROM site_settings WHERE key = ?1`)
      .bind(SLIP_SETTINGS_KEY)
      .first<{ value: string }>();
    return parseSlipSettings(row?.value ?? null);
  } catch {
    return { ...DEFAULT_SLIP_SETTINGS };
  }
}

export async function saveSlipSettings(
  d1: D1Database,
  settings: SlipSettings,
): Promise<void> {
  await d1
    .prepare(
      `INSERT INTO site_settings (key, value, updated_at) VALUES (?1, ?2, ?3)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    )
    .bind(
      SLIP_SETTINGS_KEY,
      JSON.stringify(parseSlipSettings(settings)),
      new Date().toISOString(),
    )
    .run();
}

/** The configured provider (secrets registry), or null. */
export async function resolveSlipVerifier(
  env: Env,
): Promise<SlipVerifier | null> {
  const s = await getSecrets(env as never, [
    "SLIP_VERIFY_PROVIDER",
    "SLIP_VERIFY_API_KEY",
    "SLIP_VERIFY_BRANCH_ID",
  ]).catch(() => null);
  if (!s) return null;
  return createSlipVerifier({
    provider: (s.SLIP_VERIFY_PROVIDER ?? "").trim().toLowerCase() as never,
    apiKey: s.SLIP_VERIFY_API_KEY ?? "",
    branchId: s.SLIP_VERIFY_BRANCH_ID,
  });
}

// ─── Private storage ────────────────────────────────────────

/**
 * Where slip images go. A dedicated SLIP_BUCKET when bound; otherwise
 * the media bucket, but ONLY when it has no public custom domain
 * (MEDIA_PUBLIC_BASE_URL): media is then reachable only through the
 * Worker, which serves objects by media-row id, never by key. With a
 * public domain and no SLIP_BUCKET, slips cannot be stored privately, so
 * uploads are refused (null).
 */
export function slipBucket(env: Env): R2Bucket | null {
  if (env.SLIP_BUCKET) return env.SLIP_BUCKET;
  if ((env.MEDIA_PUBLIC_BASE_URL ?? "").trim()) return null;
  return env.MEDIA_BUCKET ?? null;
}

/** `private/slips/<order>/<check>`: no file name, nothing guessable. */
export function slipObjectKey(orderId: string, checkId: string): string {
  return `private/slips/${orderId}/${checkId}`;
}

/**
 * Buckets a stored slip may be in: the dedicated one first, then the
 * media bucket (a slip stored before SLIP_BUCKET was bound stays there).
 */
function slipBuckets(env: Env): R2Bucket[] {
  return [env.SLIP_BUCKET, env.MEDIA_BUCKET].filter((b): b is R2Bucket => !!b);
}

export async function readSlipImage(
  env: Env,
  check: Pick<ShopSlipCheck, "slipR2Key">,
): Promise<R2ObjectBody | null> {
  if (!check.slipR2Key) return null;
  for (const bucket of slipBuckets(env)) {
    const object = await bucket.get(check.slipR2Key);
    if (object) return object;
  }
  return null;
}

// ─── Submit ─────────────────────────────────────────────────

export type SlipImage = { bytes: Uint8Array };

export type SubmitResult =
  | {
      ok: true;
      checkId: string;
      status: ShopSlipCheck["status"];
      /** The same slip was already sent for this order: nothing new stored. */
      existing?: boolean;
      paymentRecorded?: boolean;
    }
  | {
      ok: false;
      reason:
        | "not_payable"
        | "storage_unavailable"
        | "invalid_image"
        | "too_large"
        | "db";
    };

/** Can a slip be sent for this order? Pending direct-PromptPay only. */
export function slipEligible(
  order: Pick<ShopOrder, "status" | "financialStatus" | "providerName">,
): boolean {
  return (
    order.status === "pending" &&
    order.financialStatus === "pending" &&
    order.providerName === PROMPTPAY_DIRECT
  );
}

/**
 * Previous uses of a transaction ref: a live check or an applied payment.
 *
 * Matched on the ref alone, upper-cased, whatever sending bank the stored
 * key names: the QR text comes from the browser, so a re-cased ref or a
 * different bank code must not make the same transfer look new. (Stored
 * keys are `<bank>:<ref>`, so the ref starts at character 5; ledger
 * references are `slip:<bank>:<ref>`, so at character 10.)
 */
async function findRefUse(
  d1: D1Database,
  transRef: string,
  orderId: string,
): Promise<{
  paymentId: string | null;
  otherCheckId: string | null;
  sameOrderCheck: { id: string; status: ShopSlipCheck["status"] } | null;
}> {
  const db = drizzle(d1);
  const ref = transRef.trim().toUpperCase();
  const [pay, checks] = await Promise.all([
    db
      .select({ id: shopPaymentTransactions.id })
      .from(shopPaymentTransactions)
      .where(
        and(
          sql`${shopPaymentTransactions.reference} GLOB ${slipLedgerRef("[0-9][0-9][0-9]:*")}`,
          sql`upper(substr(${shopPaymentTransactions.reference}, 10)) = ${ref}`,
          inArray(shopPaymentTransactions.status, ["succeeded", "unapplied"]),
        ),
      )
      .get(),
    db
      .select({
        id: shopSlipChecks.id,
        orderId: shopSlipChecks.orderId,
        status: shopSlipChecks.status,
      })
      .from(shopSlipChecks)
      .where(sql`upper(substr(${shopSlipChecks.transRef}, 5)) = ${ref}`)
      .all(),
  ]);
  const live = checks.filter(
    (c) => c.status !== "rejected" && c.status !== "duplicate",
  );
  const same = live.find((c) => c.orderId === orderId) ?? null;
  return {
    paymentId: pay?.id ?? null,
    otherCheckId: live.find((c) => c.orderId !== orderId)?.id ?? null,
    sameOrderCheck: same ? { id: same.id, status: same.status } : null,
  };
}

const isUniqueViolation = (e: unknown) =>
  /UNIQUE constraint failed/i.test(String((e as Error)?.message ?? e));

/**
 * Check one slip against an order. Records the payment only on a full
 * provider confirmation with auto-approve on. Never throws for provider
 * trouble (the slip is queued instead).
 */
export async function submitSlip(
  ctx: SettleContext,
  input: {
    order: ShopOrder;
    source: "customer" | "staff";
    image: SlipImage;
    /** Raw text of the slip's QR as decoded in the browser ("" = none). */
    qrText: string | null;
    actorId: string | null;
    /** Injected in tests; undefined = from the secrets registry. */
    verifier?: SlipVerifier | null;
    now?: Date;
  },
): Promise<SubmitResult> {
  const { env } = ctx;
  const { order } = input;
  const now = input.now ?? new Date();
  if (!slipEligible(order)) return { ok: false, reason: "not_payable" };

  const bytes = input.image.bytes;
  if (bytes.byteLength > SLIP_MAX_BYTES)
    return { ok: false, reason: "too_large" };
  const mime = sniffSlipImage(bytes);
  if (!mime) return { ok: false, reason: "invalid_image" };
  const bucket = slipBucket(env);
  if (!bucket) return { ok: false, reason: "storage_unavailable" };

  const raw = (input.qrText ?? "").trim().slice(0, 512);
  const qr = parseSlipQr(raw);

  let duplicateOfPayment: string | null = null;
  let duplicateOfCheck: string | null = null;
  if (qr) {
    const use = await findRefUse(env.DB, qr.transRef, order.id);
    // The same slip sent again for the same order: answer with the
    // existing check, store nothing new.
    if (use.sameOrderCheck && !use.paymentId) {
      return {
        ok: true,
        checkId: use.sameOrderCheck.id,
        status: use.sameOrderCheck.status,
        existing: true,
      };
    }
    duplicateOfPayment = use.paymentId;
    duplicateOfCheck = use.otherCheckId;
  }
  const duplicate = !!(duplicateOfPayment || duplicateOfCheck);

  const settings = await readSlipSettings(env.DB);
  const verifier =
    input.verifier === undefined
      ? await resolveSlipVerifier(env)
      : input.verifier;
  let provider: ProviderAnswer = { kind: "not_configured" };
  if (verifier && (!qr || duplicate)) provider = { kind: "skipped" };
  else if (verifier && qr) {
    const ppd = await readPromptpayDirectSettings(env.DB);
    provider = {
      kind: "verdict",
      verdict: await verifySlip(verifier, raw, {
        dueSatang: order.totalSatang,
        shopPromptpayId: ppd.promptpayId || null,
        now,
        maxAgeHours: settings.maxAgeHours,
      }),
    };
  }
  const assessment = assessSlip({
    qrRead: !!qr,
    qrTransRef: qr?.transRef ?? null,
    duplicate,
    provider,
    orderPlacedAt: order.createdAt ? new Date(order.createdAt) : null,
  });

  const checkId = `slp_${nanoid()}`;
  const key = slipObjectKey(order.id, checkId);
  await bucket.put(key, bytes, { httpMetadata: { contentType: mime } });

  const nowIso = now.toISOString();
  const row: typeof shopSlipChecks.$inferInsert = {
    id: checkId,
    orderId: order.id,
    source: input.source,
    slipR2Key: key,
    slipMime: mime,
    slipBytes: bytes.byteLength,
    qrPayload: raw || null,
    transRef: qr?.key ?? null,
    expectedSatang: order.totalSatang,
    slipAmountSatang: assessment.slipAmountSatang,
    slipAt: assessment.slipAt?.toISOString() ?? null,
    receiverProxy: assessment.receiverProxy?.slice(0, 64) ?? null,
    checksJson: JSON.stringify(assessment.checks),
    provider:
      verifier && provider.kind !== "not_configured" ? verifier.name : null,
    providerStatus: assessment.providerStatus,
    providerNote: assessment.providerNote,
    // `approved` only once the payment row exists (below).
    status:
      assessment.status === "approved" ? "needs_review" : assessment.status,
    duplicateOfCheck,
    duplicateOfPayment,
    createdBy: input.actorId,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  const db = drizzle(env.DB);
  try {
    try {
      await db.insert(shopSlipChecks).values(row).run();
    } catch (e) {
      if (!isUniqueViolation(e)) throw e;
      // Lost a race with another check of the same slip: now a duplicate.
      row.status = "duplicate";
      row.checksJson = JSON.stringify({
        ...assessment.checks,
        duplicate: "used",
      });
      await db.insert(shopSlipChecks).values(row).run();
    }
  } catch (e) {
    console.error("[shop.slip] could not store the slip check", e);
    await bucket.delete(key).catch(() => {});
    return { ok: false, reason: "db" };
  }

  if (
    assessment.status === "approved" &&
    row.status === "needs_review" &&
    settings.autoApprove &&
    qr
  ) {
    // Look again now that our row exists: two submissions of one transfer
    // racing through the provider lookup (e.g. with different bank codes,
    // which the unique index does not catch) both see each other here, so
    // neither pays on its own. Staff decide.
    const again = await findRefUse(env.DB, qr.transRef, order.id);
    if (again.paymentId || again.otherCheckId) {
      await db
        .update(shopSlipChecks)
        .set({
          providerNote: "possible_reuse",
          updatedAt: new Date().toISOString(),
        })
        .where(eq(shopSlipChecks.id, checkId))
        .run();
      return { ok: true, checkId, status: row.status };
    }
    const rec = await approveSlip(ctx, {
      checkId,
      actorId: null,
      note: null,
      via: "provider",
    });
    if (rec.ok) {
      return { ok: true, checkId, status: "approved", paymentRecorded: true };
    }
    await db
      .update(shopSlipChecks)
      .set({
        providerNote: `auto-approve failed: ${rec.reason}`.slice(0, 500),
        updatedAt: new Date().toISOString(),
      })
      .where(eq(shopSlipChecks.id, checkId))
      .run();
  }
  return { ok: true, checkId, status: row.status };
}

// ─── Decisions ──────────────────────────────────────────────

export type DecisionResult =
  | { ok: true; paymentTxId: string; unapplied?: boolean; already?: boolean }
  | {
      ok: false;
      reason: "not_found" | "state" | "note_required" | "order" | "db";
    };

/** Stable ledger id for a check's payment: a replay finds its own row. */
export async function slipPaymentTxId(checkId: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`slip:${checkId}`),
  );
  const hex = Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
  return `ptx_slip_${hex.slice(0, 24)}`;
}

async function finalizeApproved(
  d1: D1Database,
  checkId: string,
  input: {
    paymentTxId: string;
    via: "provider" | "staff";
    actorId: string | null;
    note: string | null;
  },
): Promise<void> {
  const now = new Date().toISOString();
  await drizzle(d1)
    .update(shopSlipChecks)
    .set({
      status: "approved",
      approvedVia: input.via,
      paymentTxId: input.paymentTxId,
      decidedBy: input.actorId,
      decidedAt: now,
      decisionNote: input.note,
      updatedAt: now,
    })
    .where(
      and(
        eq(shopSlipChecks.id, checkId),
        inArray(shopSlipChecks.status, ["needs_review", "mismatch"]),
      ),
    )
    .run();
}

/**
 * Approve a check and record the payment (see the header). `via:
 * "provider"` is the auto path (no actor, no note, pending orders only).
 */
export async function approveSlip(
  ctx: SettleContext,
  input: {
    checkId: string;
    actorId: string | null;
    note: string | null;
    via: "provider" | "staff";
  },
): Promise<DecisionResult> {
  const { env } = ctx;
  const db = drizzle(env.DB);
  const check = await db
    .select()
    .from(shopSlipChecks)
    .where(eq(shopSlipChecks.id, input.checkId))
    .get();
  if (!check) return { ok: false, reason: "not_found" };
  if (check.status === "approved" && check.paymentTxId) {
    return { ok: true, paymentTxId: check.paymentTxId, already: true };
  }
  if (!approvable(check.status)) return { ok: false, reason: "state" };
  const note = input.note?.trim().slice(0, 500) || null;
  if (input.via === "staff" && check.status === "mismatch" && !note) {
    return { ok: false, reason: "note_required" };
  }

  const txId = await slipPaymentTxId(check.id);
  const hasRow = async () =>
    !!(await db
      .select({ id: shopPaymentTransactions.id })
      .from(shopPaymentTransactions)
      .where(eq(shopPaymentTransactions.id, txId))
      .get());
  const done = async (unapplied = false): Promise<DecisionResult> => {
    await finalizeApproved(env.DB, check.id, {
      paymentTxId: txId,
      via: input.via,
      actorId: input.actorId,
      note,
    });
    return { ok: true, paymentTxId: txId, ...(unapplied ? { unapplied } : {}) };
  };
  // Recorded before (a crash between the payment and this row, or a
  // second approve): finish the check, record nothing new.
  if (await hasRow()) return done();

  const order = await db
    .select()
    .from(shopOrders)
    .where(eq(shopOrders.id, check.orderId))
    .get();
  if (!order) return { ok: false, reason: "not_found" };

  const reference = check.transRef
    ? slipLedgerRef(check.transRef)
    : `slip-check:${check.id}`;

  if (order.financialStatus === "pending" && order.status === "pending") {
    let paid;
    try {
      paid = await settleBeamPayment(ctx, order, manualChargeId(txId), {
        provider: "manual",
        method: "promptpay",
        manual: {
          txId,
          amountSatang: order.totalSatang,
          reference,
          note,
          createdBy:
            input.actorId ?? `system:slip-${check.provider ?? "verify"}`,
        },
      });
    } catch (e) {
      // The ledger refused it (this slip already paid another order).
      console.error("[shop.slip] approve could not record the payment", e);
      return { ok: false, reason: isUniqueViolation(e) ? "state" : "db" };
    }
    if (paid.justPaid) {
      await logPaymentEvent(env.DB, {
        provider: "manual",
        source: "admin",
        eventType: "slip.approved",
        providerChargeId: manualChargeId(txId),
        reference,
        amountSatang: order.totalSatang,
        currency: "THB",
        orderId: order.id,
        transactionId: txId,
        outcome: "recorded",
        detail:
          input.via === "provider"
            ? `slip approved by ${check.provider ?? "provider"}`
            : "slip approved by staff",
      });
      return done();
    }
    if (await hasRow()) return done();
  }

  // The order no longer takes money (paid another way, cancelled). Only
  // a person may book the slip, and only as unapplied money (refund due).
  if (input.via !== "staff") return { ok: false, reason: "order" };
  if (!note) return { ok: false, reason: "note_required" };
  const fresh = await db
    .select()
    .from(shopOrders)
    .where(eq(shopOrders.id, check.orderId))
    .get();
  if (fresh?.financialStatus === "pending" && fresh.status === "pending") {
    // It became payable again meanwhile: let staff retry the normal path.
    return { ok: false, reason: "order" };
  }
  try {
    const recorded = await recordUnapplied(env.DB, {
      orderId: check.orderId,
      provider: "manual",
      captureId: reference,
      amountSatang: check.slipAmountSatang ?? check.expectedSatang,
      method: "promptpay",
      reason: unappliedNote("slip_not_payable", {
        status: fresh?.financialStatus ?? "unknown",
      }),
    });
    const rowId =
      recorded ??
      (
        await db
          .select({ id: shopPaymentTransactions.id })
          .from(shopPaymentTransactions)
          .where(
            and(
              eq(shopPaymentTransactions.orderId, check.orderId),
              eq(shopPaymentTransactions.providerChargeId, reference),
              eq(shopPaymentTransactions.status, "unapplied"),
            ),
          )
          .get()
      )?.id;
    if (!rowId) return { ok: false, reason: "db" };
    await finalizeApproved(env.DB, check.id, {
      paymentTxId: rowId,
      via: "staff",
      actorId: input.actorId,
      note,
    });
    return { ok: true, paymentTxId: rowId, unapplied: true };
  } catch (e) {
    console.error("[shop.slip] could not record the slip as unapplied", e);
    return { ok: false, reason: "db" };
  }
}

/** Reject a check. The order stays pending; the customer sees the note. */
export async function rejectSlip(
  d1: D1Database,
  input: {
    checkId: string;
    actorId: string;
    customerNote: string;
    note?: string | null;
  },
): Promise<
  { ok: true } | { ok: false; reason: "not_found" | "state" | "note_required" }
> {
  const customerNote = input.customerNote.trim().slice(0, 500);
  if (!customerNote) return { ok: false, reason: "note_required" };
  const db = drizzle(d1);
  const check = await db
    .select({ id: shopSlipChecks.id, status: shopSlipChecks.status })
    .from(shopSlipChecks)
    .where(eq(shopSlipChecks.id, input.checkId))
    .get();
  if (!check) return { ok: false, reason: "not_found" };
  if (!rejectable(check.status)) return { ok: false, reason: "state" };
  const now = new Date().toISOString();
  const res = await db
    .update(shopSlipChecks)
    .set({
      status: "rejected",
      decidedBy: input.actorId,
      decidedAt: now,
      decisionNote: input.note?.trim().slice(0, 500) || null,
      customerNote,
      updatedAt: now,
    })
    .where(
      and(
        eq(shopSlipChecks.id, input.checkId),
        inArray(shopSlipChecks.status, [
          "needs_review",
          "mismatch",
          "duplicate",
        ]),
      ),
    )
    .run();
  const changed = (res.meta as { changes?: number } | undefined)?.changes ?? 0;
  return changed > 0 ? { ok: true } : { ok: false, reason: "state" };
}

// ─── Queue + retention ──────────────────────────────────────

export type SlipQueueRow = ShopSlipCheck & {
  orderNumber: string;
  orderTotalSatang: number;
  orderFinancialStatus: string;
  orderStatus: string;
};

/** Open checks first (oldest first), then the latest decided ones. */
export async function listSlipQueue(
  d1: D1Database,
  opts: { decidedLimit?: number } = {},
): Promise<{ open: SlipQueueRow[]; decided: SlipQueueRow[] }> {
  const db = drizzle(d1);
  const cols = {
    check: shopSlipChecks,
    orderNumber: shopOrders.orderNumber,
    orderTotalSatang: shopOrders.totalSatang,
    orderFinancialStatus: shopOrders.financialStatus,
    orderStatus: shopOrders.status,
  };
  const flat = (r: {
    check: ShopSlipCheck;
    orderNumber: string;
    orderTotalSatang: number;
    orderFinancialStatus: string;
    orderStatus: string;
  }): SlipQueueRow => ({
    ...r.check,
    orderNumber: r.orderNumber,
    orderTotalSatang: r.orderTotalSatang,
    orderFinancialStatus: r.orderFinancialStatus,
    orderStatus: r.orderStatus,
  });
  const [open, decided] = await Promise.all([
    db
      .select(cols)
      .from(shopSlipChecks)
      .innerJoin(shopOrders, eq(shopOrders.id, shopSlipChecks.orderId))
      .where(inArray(shopSlipChecks.status, OPEN_SLIP_STATUSES as never))
      .orderBy(asc(shopSlipChecks.createdAt))
      .limit(200)
      .all(),
    db
      .select(cols)
      .from(shopSlipChecks)
      .innerJoin(shopOrders, eq(shopOrders.id, shopSlipChecks.orderId))
      .where(inArray(shopSlipChecks.status, ["approved", "rejected"]))
      .orderBy(desc(shopSlipChecks.decidedAt))
      .limit(opts.decidedLimit ?? 20)
      .all(),
  ]);
  return { open: open.map(flat), decided: decided.map(flat) };
}

/** Checks of one order, newest first (order page, customer status). */
export async function listOrderSlipChecks(
  d1: D1Database,
  orderId: string,
): Promise<ShopSlipCheck[]> {
  return drizzle(d1)
    .select()
    .from(shopSlipChecks)
    .where(eq(shopSlipChecks.orderId, orderId))
    .orderBy(desc(shopSlipChecks.createdAt))
    .all();
}

/** Delete one slip image now (staff, PDPA request). The check row stays. */
export async function deleteSlipImage(
  env: Env,
  checkId: string,
): Promise<boolean> {
  const db = drizzle(env.DB);
  const check = await db
    .select({ id: shopSlipChecks.id, key: shopSlipChecks.slipR2Key })
    .from(shopSlipChecks)
    .where(eq(shopSlipChecks.id, checkId))
    .get();
  if (!check?.key) return false;
  for (const bucket of slipBuckets(env)) await bucket.delete(check.key);
  const now = new Date().toISOString();
  await db
    .update(shopSlipChecks)
    .set({ slipR2Key: null, slipDeletedAt: now, updatedAt: now })
    .where(eq(shopSlipChecks.id, checkId))
    .run();
  return true;
}

/**
 * Retention: delete slip images older than the configured period. The
 * check rows stay (the transaction ref must keep blocking reuse); only
 * the picture goes. Bounded per run.
 */
export async function pruneSlipImages(
  env: Env,
  now: Date = new Date(),
  opts: { limit?: number } = {},
): Promise<number> {
  const settings = await readSlipSettings(env.DB);
  const cutoff = new Date(
    now.getTime() - settings.retentionDays * 86_400_000,
  ).toISOString();
  const db = drizzle(env.DB);
  const due = await db
    .select({ id: shopSlipChecks.id })
    .from(shopSlipChecks)
    .where(
      and(
        isNotNull(shopSlipChecks.slipR2Key),
        lt(shopSlipChecks.createdAt, cutoff),
      ),
    )
    .limit(opts.limit ?? 100)
    .all();
  let deleted = 0;
  for (const row of due) {
    if (await deleteSlipImage(env, row.id)) deleted++;
  }
  return deleted;
}
