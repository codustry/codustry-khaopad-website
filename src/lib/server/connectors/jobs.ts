/**
 * Durable sync-job queue for connectors.
 *
 * - `enqueueJob` adds work (deduped per connector by `dedupeKey` while a
 *   job with that key is queued or running).
 * - `drainSyncJobs` is called by the existing cron endpoint
 *   (/api/webhooks/cron/retry). It claims due jobs with a lease, runs
 *   each manifest handler, and records the outcome.
 * - Failures follow the webhook delivery schedule (1 min, 5 min, 30 min,
 *   2 h, 12 h, ±20% jitter; then `dead`), honouring a handler's
 *   `retryAfterMs`. A `JobError` with `retryable: false` fails at once.
 * - A job whose runner died mid-run is picked up again once its lease
 *   (`locked_until`) passes.
 * - Admins can retry a failed or dead job, or cancel a queued one, from
 *   the connector's activity screen; both are audited.
 *
 * Jobs carry at most `MAX_ITEMS_PER_JOB` items (`payload.items`); use
 * `enqueueChunked` to split bigger batches.
 */
import { drizzle } from "drizzle-orm/d1";
import { and, desc, eq, inArray, lt, sql } from "drizzle-orm";
import { nanoid } from "nanoid";
import { logAudit } from "$lib/server/audit";
import { connectors, syncJobs } from "$lib/server/content/schema";
import type { ContentProvider } from "$lib/server/content/types";
import { nextState } from "$lib/server/webhooks/policy";
import { getConnectorManifest, JobError } from "./manifest";
import { connectorContext, patchConnector, toRecord } from "./service";
import type { SyncJobRecord, SyncJobStatus } from "./types";

export const MAX_ITEMS_PER_JOB = 100;
/** How long a claimed job is reserved for its runner. */
export const LEASE_MS = 5 * 60_000;
const MAX_ERROR_CHARS = 1000;

type Row = typeof syncJobs.$inferSelect;

function parse<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return (JSON.parse(raw) ?? fallback) as T;
  } catch {
    return fallback;
  }
}

export function toJobRecord(r: Row): SyncJobRecord {
  return {
    id: r.id,
    connectorId: r.connectorId,
    kind: r.kind,
    payload: parse<Record<string, unknown>>(r.payload, {}),
    status: r.status,
    attempts: r.attempts,
    nextAttemptAt: r.nextAttemptAt,
    lockedUntil: r.lockedUntil,
    lastError: r.lastError,
    result: parse<Record<string, unknown> | null>(r.result, null),
    dedupeKey: r.dedupeKey,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    finishedAt: r.finishedAt,
  };
}

export async function enqueueJob(
  d1: D1Database,
  input: {
    connectorId: string;
    kind: string;
    payload?: Record<string, unknown>;
    dedupeKey?: string | null;
    runAt?: Date;
  },
  now: Date = new Date(),
): Promise<{ id: string; deduped: boolean }> {
  const items = input.payload?.items;
  if (Array.isArray(items) && items.length > MAX_ITEMS_PER_JOB) {
    throw new Error(
      `A sync job carries at most ${MAX_ITEMS_PER_JOB} items; use enqueueChunked.`,
    );
  }
  const iso = now.toISOString();
  const id = `job_${nanoid(12)}`;
  const res = await d1
    .prepare(
      `INSERT INTO sync_jobs (id, connector_id, kind, payload, status, attempts,
         next_attempt_at, dedupe_key, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, 'queued', 0, ?5, ?6, ?7, ?7)
       ON CONFLICT DO NOTHING`,
    )
    .bind(
      id,
      input.connectorId,
      input.kind,
      JSON.stringify(input.payload ?? {}),
      (input.runAt ?? now).toISOString(),
      input.dedupeKey ?? null,
      iso,
    )
    .run();
  if ((res.meta?.changes ?? 0) > 0) return { id, deduped: false };
  const existing = await d1
    .prepare(
      `SELECT id FROM sync_jobs WHERE connector_id = ?1 AND dedupe_key = ?2
         AND status IN ('queued', 'running') LIMIT 1`,
    )
    .bind(input.connectorId, input.dedupeKey ?? null)
    .first<{ id: string }>();
  return { id: existing?.id ?? id, deduped: true };
}

/** Split `items` into jobs of at most MAX_ITEMS_PER_JOB. */
export async function enqueueChunked(
  d1: D1Database,
  input: {
    connectorId: string;
    kind: string;
    items: unknown[];
    payload?: Record<string, unknown>;
  },
): Promise<string[]> {
  const ids: string[] = [];
  for (let i = 0; i < input.items.length; i += MAX_ITEMS_PER_JOB) {
    const { id } = await enqueueJob(d1, {
      connectorId: input.connectorId,
      kind: input.kind,
      payload: {
        ...input.payload,
        items: input.items.slice(i, i + MAX_ITEMS_PER_JOB),
      },
    });
    ids.push(id);
  }
  return ids;
}

/**
 * Claim up to `limit` due jobs: queued and due, or running with an
 * expired lease. One UPDATE … RETURNING, so two overlapping cron calls
 * never take the same job.
 */
export async function claimDueJobs(
  d1: D1Database,
  limit: number,
  now: Date = new Date(),
): Promise<SyncJobRecord[]> {
  const iso = now.toISOString();
  const lease = new Date(now.getTime() + LEASE_MS).toISOString();
  const res = await d1
    .prepare(
      `UPDATE sync_jobs
         SET status = 'running', locked_until = ?2, attempts = attempts + 1, updated_at = ?1
       WHERE id IN (
         SELECT j.id FROM sync_jobs j
         JOIN connectors c ON c.id = j.connector_id
         WHERE c.status = 'active'
           AND ((j.status = 'queued' AND j.next_attempt_at <= ?1)
             OR (j.status = 'running' AND j.locked_until < ?1))
         ORDER BY j.next_attempt_at, j.id
         LIMIT ?3)
       RETURNING *`,
    )
    .bind(iso, lease, limit)
    .all<Record<string, unknown>>();
  return (res.results ?? []).map((r) =>
    toJobRecord({
      id: r.id as string,
      connectorId: r.connector_id as string,
      kind: r.kind as string,
      payload: r.payload as string,
      status: r.status as SyncJobStatus,
      attempts: r.attempts as number,
      nextAttemptAt: r.next_attempt_at as string,
      lockedUntil: (r.locked_until as string | null) ?? null,
      lastError: (r.last_error as string | null) ?? null,
      result: (r.result as string | null) ?? null,
      dedupeKey: (r.dedupe_key as string | null) ?? null,
      createdAt: r.created_at as string,
      updatedAt: r.updated_at as string,
      finishedAt: (r.finished_at as string | null) ?? null,
    }),
  );
}

export type JobOutcome = "succeeded" | "retrying" | "failed" | "dead";

/** Run one claimed job and store its outcome. */
export async function runJob(
  deps: { env: App.Platform["env"]; content: ContentProvider },
  job: SyncJobRecord,
  opts: { now?: () => Date; random?: () => number } = {},
): Promise<JobOutcome> {
  const d1 = deps.env.DB;
  const db = drizzle(d1);
  const now = opts.now ?? (() => new Date());
  const row = await db
    .select()
    .from(connectors)
    .where(eq(connectors.id, job.connectorId))
    .get();
  const connector = row ? toRecord(row) : null;
  const handler = connector
    ? getConnectorManifest(connector.kind)?.jobs?.[job.kind]
    : undefined;

  let error: unknown = null;
  let result: {
    summary?: Record<string, unknown>;
    cursor?: string | null;
  } | void = undefined;
  if (!connector) {
    error = new JobError("Connector no longer exists.", false);
  } else if (!handler) {
    error = new JobError(`No handler for job kind ${job.kind}.`, false);
  } else {
    try {
      result = await handler(connectorContext(deps, connector), job.payload);
    } catch (err) {
      error = err;
    }
  }

  const finished = now();
  const iso = finished.toISOString();
  if (!error) {
    await db
      .update(syncJobs)
      .set({
        status: "succeeded",
        lockedUntil: null,
        lastError: null,
        result: result?.summary ? JSON.stringify(result.summary) : null,
        finishedAt: iso,
        updatedAt: iso,
      })
      .where(eq(syncJobs.id, job.id))
      .run();
    if (connector) {
      await patchConnector(
        d1,
        connector.id,
        {
          lastRunAt: iso,
          ...(result && result.cursor !== undefined
            ? { cursor: result.cursor }
            : {}),
          ...(connector.status === "error"
            ? { status: "active" as const }
            : {}),
        },
        finished,
      );
    }
    return "succeeded";
  }

  const message = (
    error instanceof Error ? error.message : String(error)
  ).slice(0, MAX_ERROR_CHARS);
  const outcome =
    error instanceof JobError && !error.retryable
      ? ({ kind: "permanent" } as const)
      : ({
          kind: "retryable",
          retryAfterMs: error instanceof JobError ? error.retryAfterMs : null,
        } as const);
  const state = nextState(
    job.attempts,
    outcome,
    finished.getTime(),
    opts.random,
  );
  const status: SyncJobStatus =
    state.status === "pending" ? "queued" : (state.status as SyncJobStatus);
  await db
    .update(syncJobs)
    .set({
      status,
      lockedUntil: null,
      lastError: message,
      nextAttemptAt: state.nextAttemptAt ?? job.nextAttemptAt,
      finishedAt: status === "queued" ? null : iso,
      updatedAt: iso,
    })
    .where(eq(syncJobs.id, job.id))
    .run();
  if (connector) {
    await patchConnector(
      d1,
      connector.id,
      { lastError: message, lastErrorAt: iso },
      finished,
    );
  }
  return status === "queued" ? "retrying" : (status as "failed" | "dead");
}

export type DrainResult = {
  claimed: number;
  succeeded: number;
  retrying: number;
  failed: number;
  dead: number;
  pruned: number;
};

/**
 * Cron entry point. Runs jobs one at a time until `limit` jobs or
 * `budgetMs` elapse, then prunes finished jobs past retention.
 */
export async function drainSyncJobs(
  deps: { env: App.Platform["env"]; content: ContentProvider },
  opts: {
    limit?: number;
    budgetMs?: number;
    retentionDays?: number;
    now?: () => Date;
  } = {},
): Promise<DrainResult> {
  const d1 = deps.env.DB;
  const now = opts.now ?? (() => new Date());
  const limit = opts.limit ?? 10;
  const budget = opts.budgetMs ?? 20_000;
  const started = Date.now();
  const out: DrainResult = {
    claimed: 0,
    succeeded: 0,
    retrying: 0,
    failed: 0,
    dead: 0,
    pruned: 0,
  };
  const jobs = await claimDueJobs(d1, limit, now());
  out.claimed = jobs.length;
  for (const job of jobs) {
    if (Date.now() - started > budget) {
      // Out of time: hand the rest back without counting an attempt.
      await d1
        .prepare(
          `UPDATE sync_jobs SET status = 'queued', locked_until = NULL,
             attempts = attempts - 1 WHERE id = ?1 AND status = 'running'`,
        )
        .bind(job.id)
        .run();
      continue;
    }
    out[await runJob(deps, job, { now })] += 1;
  }
  const cutoff = new Date(
    now().getTime() - (opts.retentionDays ?? 30) * 86_400_000,
  ).toISOString();
  const pruned = await d1
    .prepare(
      `DELETE FROM sync_jobs WHERE id IN (
         SELECT id FROM sync_jobs
         WHERE status IN ('succeeded', 'cancelled') AND updated_at < ?1
         LIMIT 500)`,
    )
    .bind(cutoff)
    .run();
  out.pruned = pruned.meta?.changes ?? 0;
  return out;
}

export async function listJobs(
  d1: D1Database,
  connectorId: string,
  opts: { statuses?: SyncJobStatus[]; limit?: number } = {},
): Promise<SyncJobRecord[]> {
  const where = [eq(syncJobs.connectorId, connectorId)];
  if (opts.statuses?.length)
    where.push(inArray(syncJobs.status, opts.statuses));
  const rows = await drizzle(d1)
    .select()
    .from(syncJobs)
    .where(and(...where))
    .orderBy(desc(syncJobs.updatedAt), desc(syncJobs.id))
    .limit(opts.limit ?? 50)
    .all();
  return rows.map(toJobRecord);
}

/** Admin "Retry": a failed or dead job runs again now, with fresh attempts. */
export async function retryJob(
  d1: D1Database,
  connectorId: string,
  jobId: string,
  actorId: string | null,
  now: Date = new Date(),
): Promise<boolean> {
  const iso = now.toISOString();
  const res = await drizzle(d1)
    .update(syncJobs)
    .set({
      status: "queued",
      attempts: 0,
      nextAttemptAt: iso,
      lockedUntil: null,
      finishedAt: null,
      updatedAt: iso,
    })
    .where(
      and(
        eq(syncJobs.id, jobId),
        eq(syncJobs.connectorId, connectorId),
        inArray(syncJobs.status, ["failed", "dead"]),
      ),
    )
    .run();
  const changed = (res.meta?.changes ?? 0) > 0;
  if (changed)
    await logAudit(d1, actorId, "connector.job_retry", jobId, { connectorId });
  return changed;
}

/** Admin "Dismiss": a queued, failed or dead job is cancelled. */
export async function cancelJob(
  d1: D1Database,
  connectorId: string,
  jobId: string,
  actorId: string | null,
  now: Date = new Date(),
): Promise<boolean> {
  const iso = now.toISOString();
  const res = await drizzle(d1)
    .update(syncJobs)
    .set({
      status: "cancelled",
      lockedUntil: null,
      finishedAt: iso,
      updatedAt: iso,
    })
    .where(
      and(
        eq(syncJobs.id, jobId),
        eq(syncJobs.connectorId, connectorId),
        inArray(syncJobs.status, ["queued", "failed", "dead"]),
      ),
    )
    .run();
  const changed = (res.meta?.changes ?? 0) > 0;
  if (changed)
    await logAudit(d1, actorId, "connector.job_cancel", jobId, { connectorId });
  return changed;
}

/** Count of jobs still waiting, for tests and the cron response. */
export async function countDue(
  d1: D1Database,
  now: Date = new Date(),
): Promise<number> {
  const r = await drizzle(d1)
    .select({ n: sql<number>`count(*)` })
    .from(syncJobs)
    .where(
      and(
        eq(syncJobs.status, "queued"),
        lt(syncJobs.nextAttemptAt, now.toISOString()),
      ),
    )
    .get();
  return Number(r?.n ?? 0);
}
