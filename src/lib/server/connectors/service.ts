/**
 * Connector installs: create, read, change status, disconnect.
 *
 * Every state change an admin makes (connect, disconnect, pause,
 * capability or config change) is written to the audit log. Secret
 * values are never stored or logged here; manifests keep them in the
 * encrypted secrets registry and list the names in `secret_refs`.
 */
import { drizzle } from "drizzle-orm/d1";
import { and, desc, eq, gte, inArray, ne, sql } from "drizzle-orm";
import { nanoid } from "nanoid";
import { logAudit } from "$lib/server/audit";
import { connectors, syncJobs } from "$lib/server/content/schema";
import { syncLog } from "$lib/server/sync/schema";
import type { ContentProvider } from "$lib/server/content/types";
import {
  getConnectorManifest,
  type ConnectorContext,
  type ConnectorManifest,
} from "./manifest";
import type { ConnectorRecord, ConnectorStatus } from "./types";

type Row = typeof connectors.$inferSelect;

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    const v = JSON.parse(raw);
    return (v ?? fallback) as T;
  } catch {
    return fallback;
  }
}

export function toRecord(r: Row): ConnectorRecord {
  return {
    id: r.id,
    kind: r.kind,
    status: r.status,
    config: parseJson<Record<string, unknown>>(r.config, {}),
    capabilities: parseJson<string[]>(r.capabilities, []),
    secretRefs: parseJson<string[]>(r.secretRefs, []),
    apiKeyId: r.apiKeyId,
    webhookId: r.webhookId,
    cursor: r.cursor,
    lastRunAt: r.lastRunAt,
    lastInboundAt: r.lastInboundAt,
    lastOutboundAt: r.lastOutboundAt,
    lastError: r.lastError,
    lastErrorAt: r.lastErrorAt,
    createdBy: r.createdBy,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

export class ConnectorError extends Error {
  constructor(
    message: string,
    readonly code:
      "unknown_kind" | "already_installed" | "not_found" | "invalid",
  ) {
    super(message);
    this.name = "ConnectorError";
  }
}

export async function listConnectors(
  d1: D1Database,
): Promise<ConnectorRecord[]> {
  const rows = await drizzle(d1)
    .select()
    .from(connectors)
    .orderBy(desc(connectors.createdAt))
    .all();
  return rows.map(toRecord);
}

export async function getConnector(
  d1: D1Database,
  id: string,
): Promise<ConnectorRecord | null> {
  const row = await drizzle(d1)
    .select()
    .from(connectors)
    .where(eq(connectors.id, id))
    .get();
  return row ? toRecord(row) : null;
}

/** The live (not disconnected) install of a kind, newest first. */
export async function getActiveConnectorByKind(
  d1: D1Database,
  kind: string,
): Promise<ConnectorRecord | null> {
  const row = await drizzle(d1)
    .select()
    .from(connectors)
    .where(
      and(eq(connectors.kind, kind), ne(connectors.status, "disconnected")),
    )
    .orderBy(desc(connectors.createdAt))
    .get();
  return row ? toRecord(row) : null;
}

/** The live install that owns an API key, if any (for `origin_connector`). */
export async function getConnectorByApiKey(
  d1: D1Database,
  apiKeyId: string,
): Promise<ConnectorRecord | null> {
  const row = await drizzle(d1)
    .select()
    .from(connectors)
    .where(
      and(
        eq(connectors.apiKeyId, apiKeyId),
        ne(connectors.status, "disconnected"),
      ),
    )
    .get();
  return row ? toRecord(row) : null;
}

export async function createConnector(
  d1: D1Database,
  input: {
    kind: string;
    actorId: string | null;
    config?: Record<string, unknown>;
    capabilities?: string[];
    status?: ConnectorStatus;
  },
  now: Date = new Date(),
): Promise<ConnectorRecord> {
  const manifest = getConnectorManifest(input.kind);
  if (!manifest) {
    throw new ConnectorError(
      `Unknown connector kind ${input.kind}.`,
      "unknown_kind",
    );
  }
  if (manifest.singleton && (await getActiveConnectorByKind(d1, input.kind))) {
    throw new ConnectorError(
      `${manifest.name.en} is already connected. Disconnect it first.`,
      "already_installed",
    );
  }
  const iso = now.toISOString();
  const id = `con_${input.kind}_${nanoid(8)}`;
  const capabilities = (
    input.capabilities ?? [...manifest.capabilities]
  ).filter((c) => (manifest.capabilities as readonly string[]).includes(c));
  await drizzle(d1)
    .insert(connectors)
    .values({
      id,
      kind: input.kind,
      status: input.status ?? "pending",
      config: JSON.stringify(input.config ?? {}),
      capabilities: JSON.stringify(capabilities),
      createdBy: input.actorId,
      createdAt: iso,
      updatedAt: iso,
    })
    .run();
  await logAudit(d1, input.actorId, "connector.connect", id, {
    kind: input.kind,
  });
  return (await getConnector(d1, id))!;
}

type Patch = Partial<
  Pick<
    Row,
    | "status"
    | "apiKeyId"
    | "webhookId"
    | "cursor"
    | "lastRunAt"
    | "lastInboundAt"
    | "lastOutboundAt"
    | "lastError"
    | "lastErrorAt"
  >
> & {
  config?: Record<string, unknown>;
  capabilities?: string[];
  secretRefs?: string[];
};

/** Low-level update; no audit entry (callers decide what to log). */
export async function patchConnector(
  d1: D1Database,
  id: string,
  patch: Patch,
  now: Date = new Date(),
): Promise<void> {
  const { config, capabilities, secretRefs, ...rest } = patch;
  await drizzle(d1)
    .update(connectors)
    .set({
      ...rest,
      ...(config !== undefined ? { config: JSON.stringify(config) } : {}),
      ...(capabilities !== undefined
        ? { capabilities: JSON.stringify(capabilities) }
        : {}),
      ...(secretRefs !== undefined
        ? { secretRefs: JSON.stringify(secretRefs) }
        : {}),
      updatedAt: now.toISOString(),
    })
    .where(eq(connectors.id, id))
    .run();
}

export async function setCapabilities(
  d1: D1Database,
  connector: ConnectorRecord,
  enabled: string[],
  actorId: string | null,
): Promise<void> {
  const manifest = getConnectorManifest(connector.kind);
  const allowed = (manifest?.capabilities ?? []) as readonly string[];
  const next = enabled.filter((c) => allowed.includes(c));
  await patchConnector(d1, connector.id, { capabilities: next });
  await logAudit(d1, actorId, "connector.update", connector.id, {
    kind: connector.kind,
    capabilities: next,
  });
}

export async function setPaused(
  d1: D1Database,
  connector: ConnectorRecord,
  paused: boolean,
  actorId: string | null,
): Promise<void> {
  if (connector.status === "disconnected") {
    throw new ConnectorError("This connector is disconnected.", "invalid");
  }
  // `paused_by: "admin"` marks a pause made here. The connector's own
  // key can't undo it (activate answers 409) and can't use the Admin API
  // until an admin resumes; a pause the remote side asked for
  // (`deactivate`) is `paused_by: "remote"` and it may resume it itself.
  const { paused_by: _was, ...config } = connector.config;
  void _was;
  await patchConnector(d1, connector.id, {
    status: paused ? "paused" : "active",
    config: paused ? { ...config, paused_by: "admin" } : config,
  });
  await logAudit(
    d1,
    actorId,
    paused ? "connector.pause" : "connector.resume",
    connector.id,
    {
      kind: connector.kind,
    },
  );
}

/**
 * Disconnect: run the manifest's hook (revoke keys, wipe secrets, drop
 * webhook subscriptions), cancel queued jobs, mark the row.
 */
export async function disconnectConnector(
  deps: { env: App.Platform["env"]; content: ContentProvider },
  connector: ConnectorRecord,
  actorId: string | null,
  reason: "admin" | "remote" = "admin",
): Promise<void> {
  const d1 = deps.env.DB;
  const manifest = getConnectorManifest(connector.kind);
  if (manifest?.onDisconnect) {
    await manifest.onDisconnect(connectorContext(deps, connector));
  }
  const iso = new Date().toISOString();
  await drizzle(d1)
    .update(syncJobs)
    .set({
      status: "cancelled",
      finishedAt: iso,
      updatedAt: iso,
      lockedUntil: null,
    })
    .where(
      and(
        eq(syncJobs.connectorId, connector.id),
        inArray(syncJobs.status, ["queued"]),
      ),
    )
    .run();
  await patchConnector(d1, connector.id, { status: "disconnected" });
  await logAudit(d1, actorId, "connector.disconnect", connector.id, {
    kind: connector.kind,
    reason,
  });
}

export function connectorContext(
  deps: { env: App.Platform["env"]; content: ContentProvider },
  connector: ConnectorRecord,
): ConnectorContext {
  const d1 = deps.env.DB;
  return {
    env: deps.env,
    db: d1,
    content: deps.content,
    connector,
    log: async (entry) => {
      try {
        await drizzle(d1)
          .insert(syncLog)
          .values({
            id: nanoid(),
            source: connector.kind,
            direction: entry.direction,
            externalId: entry.externalId ?? null,
            action: entry.action,
            result: entry.result,
            detail: entry.detail ?? null,
            createdAt: new Date().toISOString(),
          })
          .run();
      } catch {
        // Activity rows are best-effort; never fail the sync for them.
      }
    },
  };
}

export type ConnectorHealth = {
  errors24h: number;
  lastActivityAt: string | null;
  queued: number;
};

/** Card numbers: 24-hour error count, last activity, queued jobs. */
export async function connectorHealth(
  d1: D1Database,
  connector: Pick<ConnectorRecord, "id" | "kind">,
  now: Date = new Date(),
): Promise<ConnectorHealth> {
  const db = drizzle(d1);
  const since = new Date(now.getTime() - 86_400_000).toISOString();
  const [logErrors, jobErrors, last, queued] = await Promise.all([
    db
      .select({ n: sql<number>`count(*)` })
      .from(syncLog)
      .where(
        and(
          eq(syncLog.source, connector.kind),
          eq(syncLog.result, "error"),
          gte(syncLog.createdAt, since),
        ),
      )
      .get(),
    db
      .select({ n: sql<number>`count(*)` })
      .from(syncJobs)
      .where(
        and(
          eq(syncJobs.connectorId, connector.id),
          inArray(syncJobs.status, ["failed", "dead"]),
          gte(syncJobs.updatedAt, since),
        ),
      )
      .get(),
    db
      .select({ at: syncLog.createdAt })
      .from(syncLog)
      .where(eq(syncLog.source, connector.kind))
      .orderBy(desc(syncLog.createdAt))
      .limit(1)
      .get(),
    db
      .select({ n: sql<number>`count(*)` })
      .from(syncJobs)
      .where(
        and(
          eq(syncJobs.connectorId, connector.id),
          inArray(syncJobs.status, ["queued", "running"]),
        ),
      )
      .get(),
  ]);
  return {
    errors24h: Number(logErrors?.n ?? 0) + Number(jobErrors?.n ?? 0),
    lastActivityAt: last?.at ?? null,
    queued: Number(queued?.n ?? 0),
  };
}

export type { ConnectorManifest };
