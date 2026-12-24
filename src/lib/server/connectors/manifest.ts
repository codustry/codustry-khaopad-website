/**
 * Connector manifests.
 *
 * A connector is a code-side manifest plus a `connectors` row per
 * install. The manifest says what the connector can do and how to run
 * its jobs; the row holds the install's state (status, config, cursor,
 * last error). Register a manifest once at module load:
 *
 * ```ts
 * export const exampleConnector = defineConnector({
 *   id: "example",
 *   name: { en: "Example", th: "ตัวอย่าง" },
 *   description: { en: "…", th: "…" },
 *   capabilities: ["orders.export", "inventory.sync"],
 *   auth: "api_token",
 *   jobs: {
 *     "orders.pull": async (ctx, payload) => {
 *       // … at most 100 items per job …
 *       return { summary: { imported: 12 }, cursor: "…" };
 *     },
 *   },
 * });
 * registerConnector(exampleConnector);
 * ```
 *
 * Job handlers throw `JobError` to say whether a failure is worth
 * retrying; any other throw is retried on the webhook backoff schedule.
 */
import type { ContentProvider } from "$lib/server/content/types";
import type { ConnectorRecord } from "./types";

export const CONNECTOR_CAPABILITIES = [
  "orders.import",
  "orders.export",
  "products.sync",
  "inventory.sync",
  "accounting.post",
] as const;
export type ConnectorCapability = (typeof CONNECTOR_CAPABILITIES)[number];

export type ConnectorAuth = "pairing_code" | "oauth" | "api_token";

/** A string per admin locale; `en` is the fallback. */
export type Localized = { en: string; th?: string };

export type ConfigField = {
  key: string;
  label: Localized;
  help?: Localized;
  type: "text" | "number" | "boolean" | "date";
  default?: string | number | boolean | null;
};

/** Context handed to every job handler and hook. */
export type ConnectorContext = {
  env: App.Platform["env"];
  db: D1Database;
  content: ContentProvider;
  connector: ConnectorRecord;
  /** Append an activity row (sync_log, source = connector kind). */
  log: (entry: {
    direction: "inbound" | "outbound";
    action: string;
    result: "created" | "replayed" | "applied" | "skipped" | "error";
    externalId?: string | null;
    detail?: string | null;
  }) => Promise<void>;
};

export type JobResult = {
  /** Short JSON summary shown in the activity view. */
  summary?: Record<string, unknown>;
  /**
   * New poll cursor. Saved only after the handler returns, i.e. after
   * the page it describes has been committed.
   */
  cursor?: string | null;
};

export type JobHandler = (
  ctx: ConnectorContext,
  payload: Record<string, unknown>,
) => Promise<JobResult | void>;

export type ConnectorManifest = {
  /** Stable id, stored as `connectors.kind`. Lowercase, a–z 0–9 and `_`. */
  id: string;
  name: Localized;
  description: Localized;
  capabilities: readonly ConnectorCapability[];
  auth: ConnectorAuth;
  /** At most one install per site. */
  singleton?: boolean;
  config?: readonly ConfigField[];
  /** Job kinds this connector runs. */
  jobs?: Record<string, JobHandler>;
  /** Job kind the "Sync now" button queues, if any. */
  syncNowJob?: string;
  /** Called when an admin disconnects, before the row is marked. */
  onDisconnect?: (ctx: ConnectorContext) => Promise<void>;
  /** Admin URL with this connector's own setup screen, if it has one. */
  setupHref?: string;
  /**
   * For `auth: "pairing_code"`: create (or regenerate) a one-time code a
   * super admin pastes into the other system. Shown once, never stored.
   */
  createPairing?: (
    deps: { env: App.Platform["env"]; content: ContentProvider },
    input: { siteUrl: string; siteName: string; actorId: string },
  ) => Promise<{ code: string; connectorId: string; expiresAt: string }>;
};

/** A failure a job handler can classify. */
export class JobError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
    readonly retryAfterMs: number | null = null,
  ) {
    super(message);
    this.name = "JobError";
  }
}

const ID_RE = /^[a-z][a-z0-9_]{1,39}$/;

export function defineConnector(m: ConnectorManifest): ConnectorManifest {
  if (!ID_RE.test(m.id)) {
    throw new Error(`Connector id "${m.id}" must match ${ID_RE}.`);
  }
  for (const c of m.capabilities) {
    if (!(CONNECTOR_CAPABILITIES as readonly string[]).includes(c)) {
      throw new Error(`Connector ${m.id}: unknown capability ${c}.`);
    }
  }
  if (m.syncNowJob && !m.jobs?.[m.syncNowJob]) {
    throw new Error(
      `Connector ${m.id}: syncNowJob "${m.syncNowJob}" has no handler.`,
    );
  }
  return Object.freeze({ ...m });
}

const registry = new Map<string, ConnectorManifest>();

export function registerConnector(m: ConnectorManifest): void {
  const existing = registry.get(m.id);
  if (existing && existing !== m) {
    throw new Error(`Connector "${m.id}" is already registered.`);
  }
  registry.set(m.id, m);
}

export function getConnectorManifest(
  kind: string,
): ConnectorManifest | undefined {
  return registry.get(kind);
}

export function listConnectorManifests(): ConnectorManifest[] {
  return [...registry.values()].sort((a, b) =>
    a.name.en.localeCompare(b.name.en),
  );
}

/** Test helper: forget a registration. */
export function unregisterConnector(id: string): void {
  registry.delete(id);
}

export function localized(v: Localized, locale: string): string {
  return (locale === "th" ? v.th : undefined) ?? v.en;
}
