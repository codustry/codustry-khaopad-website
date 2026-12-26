/**
 * Product sync tables (0062). Not in drizzle.config.ts's schema, like
 * the shop tables: the migration is hand-written. See the migration
 * header for why `product_id` has no foreign key.
 */
import {
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

export const connectorProducts = sqliteTable(
  "connector_products",
  {
    connectorId: text("connector_id").notNull(),
    externalId: text("external_id").notNull(),
    productId: text("product_id"),
    revision: integer("revision").notNull().default(0),
    snapshot: text("snapshot").notNull().default("{}"),
    sellOnline: integer("sell_online", { mode: "boolean" })
      .notNull()
      .default(false),
    sourceStatus: text("source_status", {
      enum: ["active", "archived", "deleted"],
    })
      .notNull()
      .default("active"),
    /** NULL = store default (`syncTitleDescription`). */
    syncTitleDescription: integer("sync_title_description", {
      mode: "boolean",
    }),
    hiddenBySourceAt: text("hidden_by_source_at"),
    sourceDeletedAt: text("source_deleted_at"),
    khaopadDeletedAt: text("khaopad_deleted_at"),
    warnings: text("warnings").notNull().default("[]"),
    lastError: text("last_error"),
    lastErrorCode: text("last_error_code"),
    receivedAt: text("received_at").notNull(),
    syncedAt: text("synced_at"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.connectorId, t.externalId] }),
    productIdx: index("connector_products_product_idx").on(t.productId),
    receivedIdx: index("connector_products_received_idx").on(
      t.connectorId,
      t.receivedAt,
    ),
  }),
);

export const connectorVariantLinks = sqliteTable(
  "connector_variant_links",
  {
    connectorId: text("connector_id").notNull(),
    externalVariantId: text("external_variant_id").notNull(),
    externalProductId: text("external_product_id").notNull(),
    variantId: text("variant_id").notNull(),
    missingAt: text("missing_at"),
    createdAt: text("created_at").notNull(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.connectorId, t.externalVariantId] }),
    variantIdx: uniqueIndex("connector_variant_links_variant_idx").on(
      t.variantId,
    ),
  }),
);

export const connectorMedia = sqliteTable(
  "connector_media",
  {
    connectorId: text("connector_id").notNull(),
    externalId: text("external_id").notNull(),
    sha256: text("sha256"),
    mediaId: text("media_id").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.connectorId, t.externalId] }),
    shaIdx: index("connector_media_sha_idx").on(t.connectorId, t.sha256),
  }),
);

export type ConnectorProductRow = typeof connectorProducts.$inferSelect;
