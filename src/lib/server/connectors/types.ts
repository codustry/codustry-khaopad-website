import type {
  ConnectorStatus,
  SyncJobStatus,
} from "$lib/server/content/schema";

export type { ConnectorStatus, SyncJobStatus };

/** A `connectors` row with its JSON columns parsed. */
export type ConnectorRecord = {
  id: string;
  kind: string;
  status: ConnectorStatus;
  config: Record<string, unknown>;
  capabilities: string[];
  secretRefs: string[];
  apiKeyId: string | null;
  webhookId: string | null;
  cursor: string | null;
  lastRunAt: string | null;
  lastInboundAt: string | null;
  lastOutboundAt: string | null;
  lastError: string | null;
  lastErrorAt: string | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
};

export type SyncJobRecord = {
  id: string;
  connectorId: string;
  kind: string;
  payload: Record<string, unknown>;
  status: SyncJobStatus;
  attempts: number;
  nextAttemptAt: string;
  lockedUntil: string | null;
  lastError: string | null;
  result: Record<string, unknown> | null;
  dedupeKey: string | null;
  createdAt: string;
  updatedAt: string;
  finishedAt: string | null;
};
