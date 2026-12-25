/**
 * Connector framework against the real migrations: manifests, installs,
 * the sync-job queue (lease, backoff, dead, retry, dedupe, chunking),
 * audit entries, and the cron endpoint that drains it.
 */
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { d1Shim, migratedDatabase } from "$lib/server/testing/sqlite-d1";
import {
  cancelJob,
  claimDueJobs,
  connectorHealth,
  createConnector,
  defineConnector,
  disconnectConnector,
  drainSyncJobs,
  enqueueChunked,
  enqueueJob,
  getConnector,
  JobError,
  LEASE_MS,
  listConnectorManifests,
  listJobs,
  MAX_ITEMS_PER_JOB,
  patchConnector,
  registerConnector,
  retryJob,
  setCapabilities,
  setPaused,
  unregisterConnector,
  type ConnectorManifest,
  type JobHandler,
} from "./index";
import { RETRY_DELAYS_MS, MAX_ATTEMPTS } from "$lib/server/webhooks/policy";
import { GET as cronRoute } from "../../../routes/api/webhooks/cron/retry/+server";

let sqlite: Database.Database;
let d1: D1Database;
let env: App.Platform["env"];
const content = { listWebhooksByEvent: async () => [] } as never;
const deps = () => ({ env, content });

let behaviour: JobHandler;
let disconnected: string[];

function testManifest(overrides: Partial<ConnectorManifest> = {}) {
  return defineConnector({
    id: "testconn",
    name: { en: "Test connector", th: "ตัวทดสอบ" },
    description: { en: "For tests" },
    capabilities: ["orders.import", "inventory.sync"],
    auth: "api_token",
    singleton: true,
    jobs: { "orders.pull": (ctx, payload) => behaviour(ctx, payload) },
    syncNowJob: "orders.pull",
    onDisconnect: async (ctx) => {
      disconnected.push(ctx.connector.id);
    },
    ...overrides,
  });
}

const audit = (action: string) =>
  (
    sqlite
      .prepare(`SELECT COUNT(*) AS c FROM audit_log WHERE action = ?`)
      .get(action) as { c: number }
  ).c;

const jobRow = (id: string) =>
  sqlite.prepare(`SELECT * FROM sync_jobs WHERE id = ?`).get(id) as Record<
    string,
    unknown
  >;

async function activeConnector() {
  const c = await createConnector(d1, { kind: "testconn", actorId: null });
  await patchConnector(d1, c.id, { status: "active" });
  return (await getConnector(d1, c.id))!;
}

beforeEach(() => {
  sqlite = migratedDatabase();
  d1 = d1Shim(sqlite);
  env = { DB: d1 } as App.Platform["env"];
  behaviour = async () => ({ summary: { ok: 1 } });
  disconnected = [];
  registerConnector(testManifest());
});

afterEach(() => unregisterConnector("testconn"));

describe("manifests", () => {
  it("validates ids, capabilities and syncNowJob", () => {
    expect(() => testManifest({ id: "Bad Id" })).toThrow(/must match/);
    expect(() => testManifest({ capabilities: ["teleport" as never] })).toThrow(
      /unknown capability/,
    );
    expect(() => testManifest({ syncNowJob: "nope" })).toThrow(/no handler/);
    expect(() => registerConnector(testManifest())).toThrow(
      /already registered/,
    );
  });

  it("ships the Tonbab manifest", () => {
    const ids = listConnectorManifests().map((m) => m.id);
    expect(ids).toContain("tonbab");
  });
});

describe("installs", () => {
  it("creates pending with all capabilities, enforces singleton, audits", async () => {
    const c = await createConnector(d1, { kind: "testconn", actorId: null });
    expect(c.id).toMatch(/^con_testconn_/);
    expect(c.status).toBe("pending");
    expect(c.capabilities).toEqual(["orders.import", "inventory.sync"]);
    await expect(
      createConnector(d1, { kind: "testconn", actorId: null }),
    ).rejects.toThrow(/already connected/);
    await expect(
      createConnector(d1, { kind: "nope", actorId: null }),
    ).rejects.toThrow(/Unknown/);
    expect(audit("connector.connect")).toBe(1);
  });

  it("capabilities are limited to the manifest's; pause/resume are audited", async () => {
    const c = await activeConnector();
    await setCapabilities(d1, c, ["inventory.sync", "accounting.post"], null);
    expect((await getConnector(d1, c.id))!.capabilities).toEqual([
      "inventory.sync",
    ]);
    await setPaused(d1, c, true, null);
    expect((await getConnector(d1, c.id))!.status).toBe("paused");
    await setPaused(d1, c, false, null);
    expect((await getConnector(d1, c.id))!.status).toBe("active");
    expect(
      audit("connector.update") +
        audit("connector.pause") +
        audit("connector.resume"),
    ).toBe(3);
  });

  it("disconnect runs the hook, cancels queued jobs, frees the singleton slot", async () => {
    const c = await activeConnector();
    const { id } = await enqueueJob(d1, {
      connectorId: c.id,
      kind: "orders.pull",
    });
    await disconnectConnector(deps(), c, null);
    expect(disconnected).toEqual([c.id]);
    expect((await getConnector(d1, c.id))!.status).toBe("disconnected");
    expect(jobRow(id).status).toBe("cancelled");
    expect(audit("connector.disconnect")).toBe(1);
    await expect(
      createConnector(d1, { kind: "testconn", actorId: null }),
    ).resolves.toBeTruthy();
  });
});

describe("sync jobs", () => {
  it("runs a due job, stores the summary and advances the cursor after success", async () => {
    const c = await activeConnector();
    behaviour = async (ctx) => {
      await ctx.log({
        direction: "inbound",
        action: "orders.pull",
        result: "applied",
        externalId: "o1",
      });
      return { summary: { imported: 3 }, cursor: "c-2" };
    };
    const { id } = await enqueueJob(d1, {
      connectorId: c.id,
      kind: "orders.pull",
    });
    const r = await drainSyncJobs(deps());
    expect(r).toMatchObject({ claimed: 1, succeeded: 1 });
    expect(jobRow(id)).toMatchObject({
      status: "succeeded",
      attempts: 1,
      result: JSON.stringify({ imported: 3 }),
    });
    const after = (await getConnector(d1, c.id))!;
    expect(after.cursor).toBe("c-2");
    expect(after.lastRunAt).not.toBeNull();
    const log = sqlite.prepare(`SELECT source, result FROM sync_log`).all();
    expect(log).toEqual([{ source: "testconn", result: "applied" }]);
  });

  it("a failing handler does not move the cursor", async () => {
    const c = await activeConnector();
    await patchConnector(d1, c.id, { cursor: "c-1" });
    behaviour = async () => {
      throw new Error("upstream 500");
    };
    await enqueueJob(d1, { connectorId: c.id, kind: "orders.pull" });
    await drainSyncJobs(deps());
    const after = (await getConnector(d1, c.id))!;
    expect(after.cursor).toBe("c-1");
    expect(after.lastError).toBe("upstream 500");
  });

  it("retries on the webhook schedule, honours retryAfter, then goes dead", async () => {
    const c = await activeConnector();
    let calls = 0;
    behaviour = async () => {
      calls++;
      throw new JobError(
        "rate limited",
        true,
        calls === 1 ? 3 * 60 * 60_000 : null,
      );
    };
    // Enqueue on the same pinned clock the ticks use, so the test does not
    // depend on today's date.
    let t = Date.parse("2026-12-25T00:00:00Z");
    const { id } = await enqueueJob(
      d1,
      { connectorId: c.id, kind: "orders.pull" },
      new Date(t),
    );
    const tick = () => drainSyncJobs(deps(), { now: () => new Date(t) });

    await tick();
    let row = jobRow(id);
    expect(row.status).toBe("queued");
    // Retry-After (3 h) beats the first backoff step (1 min).
    expect(
      Date.parse(row.next_attempt_at as string) - t,
    ).toBeGreaterThanOrEqual(3 * 60 * 60_000);

    for (let attempt = 2; attempt <= MAX_ATTEMPTS; attempt++) {
      t = Date.parse(jobRow(id).next_attempt_at as string) + 1;
      await tick();
    }
    row = jobRow(id);
    expect(row.status).toBe("dead");
    expect(row.attempts).toBe(MAX_ATTEMPTS);
    expect(calls).toBe(RETRY_DELAYS_MS.length + 1);
  });

  it("a non-retryable JobError fails at once; Retry requeues with fresh attempts", async () => {
    const c = await activeConnector();
    behaviour = async () => {
      throw new JobError("bad credentials", false);
    };
    const { id } = await enqueueJob(d1, {
      connectorId: c.id,
      kind: "orders.pull",
    });
    expect(await drainSyncJobs(deps())).toMatchObject({ failed: 1 });
    expect(jobRow(id).status).toBe("failed");
    expect((await connectorHealth(d1, c)).errors24h).toBe(1);

    behaviour = async () => ({});
    expect(await retryJob(d1, c.id, id, null)).toBe(true);
    expect(jobRow(id)).toMatchObject({ status: "queued", attempts: 0 });
    await drainSyncJobs(deps());
    expect(jobRow(id).status).toBe("succeeded");
    expect(audit("connector.job_retry")).toBe(1);
    // Can't retry a succeeded job, or one from another connector.
    expect(await retryJob(d1, c.id, id, null)).toBe(false);
  });

  it("an unknown job kind fails permanently", async () => {
    const c = await activeConnector();
    const { id } = await enqueueJob(d1, { connectorId: c.id, kind: "nope" });
    await drainSyncJobs(deps());
    expect(jobRow(id)).toMatchObject({ status: "failed" });
    expect(String(jobRow(id).last_error)).toMatch(/No handler/);
  });

  it("only active connectors' jobs run; paused jobs wait", async () => {
    const c = await activeConnector();
    await setPaused(d1, c, true, null);
    const { id } = await enqueueJob(d1, {
      connectorId: c.id,
      kind: "orders.pull",
    });
    expect((await drainSyncJobs(deps())).claimed).toBe(0);
    await setPaused(d1, (await getConnector(d1, c.id))!, false, null);
    expect((await drainSyncJobs(deps())).claimed).toBe(1);
    expect(jobRow(id).status).toBe("succeeded");
  });

  it("dedupes by key while queued; a key is reusable after the job finishes", async () => {
    const c = await activeConnector();
    const a = await enqueueJob(d1, {
      connectorId: c.id,
      kind: "orders.pull",
      dedupeKey: "poll",
    });
    const b = await enqueueJob(d1, {
      connectorId: c.id,
      kind: "orders.pull",
      dedupeKey: "poll",
    });
    expect(b).toEqual({ id: a.id, deduped: true });
    await drainSyncJobs(deps());
    const c2 = await enqueueJob(d1, {
      connectorId: c.id,
      kind: "orders.pull",
      dedupeKey: "poll",
    });
    expect(c2.deduped).toBe(false);
  });

  it("caps items per job and chunks larger batches", async () => {
    const c = await activeConnector();
    const items = Array.from({ length: 250 }, (_, i) => i);
    await expect(
      enqueueJob(d1, {
        connectorId: c.id,
        kind: "orders.pull",
        payload: { items },
      }),
    ).rejects.toThrow(/at most 100/);
    const ids = await enqueueChunked(d1, {
      connectorId: c.id,
      kind: "orders.pull",
      items,
    });
    expect(ids).toHaveLength(3);
    const sizes = ids.map(
      (id) =>
        (JSON.parse(jobRow(id).payload as string).items as unknown[]).length,
    );
    expect(sizes).toEqual([MAX_ITEMS_PER_JOB, MAX_ITEMS_PER_JOB, 50]);
  });

  it("a claimed job is not claimed twice; an expired lease is reclaimed", async () => {
    const c = await activeConnector();
    const t0 = new Date("2026-12-25T00:00:00Z");
    await enqueueJob(d1, { connectorId: c.id, kind: "orders.pull" }, t0);
    expect(await claimDueJobs(d1, 10, t0)).toHaveLength(1);
    expect(await claimDueJobs(d1, 10, t0)).toHaveLength(0);
    const later = new Date(t0.getTime() + LEASE_MS + 1);
    const again = await claimDueJobs(d1, 10, later);
    expect(again).toHaveLength(1);
    expect(again[0].attempts).toBe(2);
  });

  it("cancel dismisses queued/failed jobs; listJobs filters by status", async () => {
    const c = await activeConnector();
    const { id } = await enqueueJob(d1, {
      connectorId: c.id,
      kind: "orders.pull",
    });
    expect(await cancelJob(d1, c.id, id, null)).toBe(true);
    expect(
      (await listJobs(d1, c.id, { statuses: ["cancelled"] })).map((j) => j.id),
    ).toEqual([id]);
    expect(audit("connector.job_cancel")).toBe(1);
  });
});

describe("cron endpoint", () => {
  it("drains sync jobs alongside webhook retries", async () => {
    const c = await activeConnector();
    await enqueueJob(d1, { connectorId: c.id, kind: "orders.pull" });
    const request = new Request(
      "https://shop.example.com/api/webhooks/cron/retry",
      {
        headers: { "x-cron-secret": "s3cret-for-tests-only" },
      },
    );
    const res = await cronRoute({
      request,
      platform: { env: { DB: d1, CRON_SECRET: "s3cret-for-tests-only" } },
      locals: {
        content: {
          listDueWebhookDeliveries: async () => [],
          pruneWebhookDeliveries: async () => 0,
          listWebhooksByEvent: async () => [],
        },
      },
    } as never);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { jobs: unknown };
    expect(body.jobs).toMatchObject({ claimed: 1, succeeded: 1 });
  });
});
