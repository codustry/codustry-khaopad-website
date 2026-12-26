/**
 * Durable webhook delivery (#113) end to end: D1ContentProvider over real
 * SQLite with every migration replayed, the real dispatcher and retry
 * sweep, and a stubbed `fetch` standing in for the receiver.
 */
import type Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { D1ContentProvider } from "$lib/server/content/providers/d1";
import type { WebhookDeliveryRecord } from "$lib/server/content/types";
import { d1Shim, migratedDatabase } from "$lib/server/testing/sqlite-d1";
import { dispatchEvent, redeliver, retryDueDeliveries } from "./index";
import { MAX_ATTEMPTS } from "./policy";
import { verifySignatureV2 } from "./signature";

let sqlite: Database.Database;
let content: D1ContentProvider;
let webhookId: string;
let webhookSecret: string;

type Call = { url: string; headers: Record<string, string>; body: string };
let calls: Call[];

/** Queue of receiver answers; the last one repeats. */
function receiver(...answers: Array<(() => Response) | Error>) {
  calls = [];
  const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
    calls.push({
      url,
      headers: init.headers as Record<string, string>,
      body: String(init.body),
    });
    const next = answers.length > 1 ? answers.shift()! : answers[0];
    if (next instanceof Error) throw next;
    return next();
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const status =
  (code: number, headers: Record<string, string> = {}) =>
  () =>
    new Response(code === 204 ? null : `status ${code}`, {
      status: code,
      headers,
    });

const fire = () =>
  dispatchEvent(content, {
    event: "order.paid" as never,
    payload: { orderId: "o1" },
  });

function rows(): string[] {
  return (
    sqlite
      .prepare(`SELECT id FROM webhook_deliveries ORDER BY created_at, id`)
      .all() as { id: string }[]
  ).map((r) => r.id);
}

async function only(): Promise<WebhookDeliveryRecord> {
  const ids = rows();
  expect(ids).toHaveLength(1);
  return (await content.getWebhookDelivery(ids[0]))!;
}

/** Run the sweep at the moment the row's next attempt is due. */
async function sweepWhenDue(d: WebhookDeliveryRecord) {
  return retryDueDeliveries(content, {
    now: Date.parse(d.nextAttemptAt!) + 1,
  });
}

beforeEach(async () => {
  sqlite = migratedDatabase();
  content = new D1ContentProvider(d1Shim(sqlite));
  const wh = await content.createWebhook({
    label: "erp",
    url: "https://hooks.example.com/orders",
    events: ["order.paid" as never],
  });
  webhookId = wh.id;
  webhookSecret = wh.secret;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("durable webhook delivery", () => {
  it("retries a 5xx and succeeds, with a stable event id and body", async () => {
    receiver(status(503), status(204));
    await fire();

    let d = await only();
    expect(d.status).toBe("pending");
    expect(d.attempt).toBe(1);
    expect(d.responseStatus).toBe(503);
    const due = Date.parse(d.nextAttemptAt!) - Date.now();
    expect(due).toBeGreaterThan(40_000);
    expect(due).toBeLessThanOrEqual(73_000);

    // Not due yet: nothing happens.
    expect((await retryDueDeliveries(content)).attempted).toBe(0);
    expect(calls).toHaveLength(1);

    const res = await sweepWhenDue(d);
    expect(res).toMatchObject({ due: 1, attempted: 1, succeeded: 1 });
    d = await only();
    expect(d.status).toBe("succeeded");
    expect(d.ok).toBe(true);
    expect(d.attempt).toBe(2);
    expect(d.nextAttemptAt).toBeNull();

    expect(calls).toHaveLength(2);
    const [a, b] = calls;
    expect(a.headers["X-Khaopad-Event-Id"]).toBe(d.eventId);
    expect(b.headers["X-Khaopad-Event-Id"]).toBe(d.eventId);
    expect(a.headers["X-Khaopad-Delivery"]).not.toBe(
      b.headers["X-Khaopad-Delivery"],
    );
    expect([
      a.headers["X-Khaopad-Attempt"],
      b.headers["X-Khaopad-Attempt"],
    ]).toEqual(["1", "2"]);
    expect(b.body).toBe(a.body);
    expect(b.headers["X-Khaopad-Signature"]).toBe(
      a.headers["X-Khaopad-Signature"],
    );
    // v2 is signed fresh per attempt and verifies against the body.
    for (const call of [a, b]) {
      expect(call.headers["Khaopad-Signature"]).toMatch(
        /^t=\d+,v1=[0-9a-f]{64}$/,
      );
      const v = await verifySignatureV2(
        webhookSecret,
        call.body,
        call.headers["Khaopad-Signature"],
      );
      expect(v.ok).toBe(true);
    }
    expect(JSON.parse(a.body)).toMatchObject({
      eventId: d.eventId,
      event: "order.paid",
      data: { orderId: "o1" },
    });
  });

  it("goes dead after the last attempt and is not retried again", async () => {
    receiver(new Error("connect ECONNREFUSED"));
    await fire();
    let d = await only();
    expect(d.status).toBe("pending");
    expect(d.responseExcerpt).toMatch(/ECONNREFUSED/);

    for (let i = 2; i <= MAX_ATTEMPTS; i++) {
      await sweepWhenDue(d);
      d = await only();
      expect(d.attempt).toBe(i);
    }
    expect(d.status).toBe("dead");
    expect(d.nextAttemptAt).toBeNull();
    expect(calls).toHaveLength(MAX_ATTEMPTS);
    expect(
      new Set(calls.map((c) => c.headers["X-Khaopad-Event-Id"])).size,
    ).toBe(1);

    const later = await retryDueDeliveries(content, {
      now: Date.now() + 30 * 86_400_000,
    });
    expect(later.due).toBe(0);
    expect(calls).toHaveLength(MAX_ATTEMPTS);
  });

  it("does not retry a non-retryable 4xx", async () => {
    receiver(status(422));
    await fire();
    const d = await only();
    expect(d.status).toBe("failed");
    expect(d.attempt).toBe(1);
    expect(d.responseStatus).toBe(422);
    expect(d.nextAttemptAt).toBeNull();
    await retryDueDeliveries(content, { now: Date.now() + 86_400_000 });
    expect(calls).toHaveLength(1);
  });

  it("honours Retry-After on a 429", async () => {
    receiver(status(429, { "Retry-After": "3600" }), status(200));
    const t0 = Date.now();
    await fire();
    const d = await only();
    expect(d.status).toBe("pending");
    expect(Date.parse(d.nextAttemptAt!) - t0).toBeGreaterThanOrEqual(3_600_000);
    // The normal 1-minute backoff would be due here; Retry-After is not.
    expect(
      (await retryDueDeliveries(content, { now: t0 + 5 * 60_000 })).due,
    ).toBe(0);
    await sweepWhenDue(d);
    expect((await only()).status).toBe("succeeded");
    expect(calls).toHaveLength(2);
  });

  it("marks a delivery failed when the URL no longer validates", async () => {
    receiver(status(200));
    sqlite
      .prepare(`UPDATE webhooks SET url = 'https://127.0.0.1/x' WHERE id = ?`)
      .run(webhookId);
    await fire();
    const d = await only();
    expect(d.status).toBe("failed");
    expect(d.responseExcerpt).toMatch(/^Not delivered/);
    expect(calls).toHaveLength(0);
  });

  it("never sends one attempt twice from overlapping sweeps", async () => {
    receiver(status(500), status(200));
    await fire();
    const d = await only();
    const now = Date.parse(d.nextAttemptAt!) + 1;
    const [r1, r2] = await Promise.all([
      retryDueDeliveries(content, { now }),
      retryDueDeliveries(content, { now }),
    ]);
    expect(r1.attempted + r2.attempted).toBe(1);
    expect(calls).toHaveLength(2);
  });

  it("retries due deliveries on the side of the next dispatch", async () => {
    receiver(status(500), status(200));
    await fire();
    // Make the pending retry due now.
    sqlite
      .prepare(`UPDATE webhook_deliveries SET next_attempt_at = ?`)
      .run(new Date(Date.now() - 1000).toISOString());
    await dispatchEvent(content, {
      event: "article.publish" as never, // no subscriber
      payload: {},
    });
    expect((await only()).status).toBe("succeeded");
  });

  it("Retry now on a dead delivery keeps the event id and resets the budget", async () => {
    receiver(status(500));
    await fire();
    let d = await only();
    while (d.status === "pending") {
      await sweepWhenDue(d);
      d = await only();
    }
    expect(d.status).toBe("dead");

    receiver(status(200));
    const r = await redeliver(content, d.id);
    expect(r).toEqual({ ok: true, deliveryId: d.id, status: "succeeded" });
    const after = await only();
    expect(after.status).toBe("succeeded");
    expect(after.attempt).toBe(1);
    expect(calls[0].headers["X-Khaopad-Event-Id"]).toBe(d.eventId);
  });

  it("Redeliver on a success sends a new delivery of the same event", async () => {
    receiver(status(200));
    await fire();
    const d = await only();
    const r = await redeliver(content, d.id);
    expect(r.ok).toBe(true);
    const ids = rows();
    expect(ids).toHaveLength(2);
    const copy = (await content.getWebhookDelivery(
      ids.find((id) => id !== d.id)!,
    ))!;
    expect(copy.eventId).toBe(d.eventId);
    expect(copy.payload).toBe(d.payload);
    expect(copy.status).toBe("succeeded");
    expect((await content.getWebhookDelivery(d.id))!.status).toBe("succeeded");
    expect(calls.map((c) => c.headers["X-Khaopad-Event-Id"])).toEqual([
      d.eventId,
      d.eventId,
    ]);
  });

  it("refuses to redeliver a pending delivery or an unknown id", async () => {
    receiver(status(500));
    await fire();
    const d = await only();
    expect(await redeliver(content, d.id)).toEqual({
      ok: false,
      reason: "pending",
    });
    expect(await redeliver(content, "nope")).toEqual({
      ok: false,
      reason: "not_found",
    });
  });

  it("prunes old finished deliveries but keeps pending ones", async () => {
    receiver(status(500));
    await fire();
    receiver(status(200));
    await fire();
    const old = new Date(Date.now() - 40 * 86_400_000).toISOString();
    sqlite.prepare(`UPDATE webhook_deliveries SET created_at = ?`).run(old);
    const pruned = await content.pruneWebhookDeliveries(
      new Date(Date.now() - 30 * 86_400_000).toISOString(),
      500,
    );
    expect(pruned).toBe(1);
    expect((await only()).status).toBe("pending");
  });

  it("lists recent deliveries, filtered by status", async () => {
    receiver(status(422));
    await fire();
    receiver(status(200));
    await fire();
    expect(await content.listRecentWebhookDeliveries()).toHaveLength(2);
    const problems = await content.listRecentWebhookDeliveries({
      statuses: ["failed", "dead"],
    });
    expect(problems.map((p) => p.status)).toEqual(["failed"]);
  });
});
