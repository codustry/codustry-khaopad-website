/**
 * @khaopad/plugin-shop — retention tables (v3.17, #160 Phase D4).
 * Migrations: drizzle/0027_customer_retention.sql, 0039 (token, confirmed_at).
 */
import { sqliteTable, text, index, uniqueIndex } from "drizzle-orm/sqlite-core";
import { sql } from "drizzle-orm";
import { shopProductVariants } from "./schema";

/**
 * Back-in-stock waitlist. One row per (variant, email) — the UNIQUE
 * index is the dedupe; subscribe uses INSERT OR IGNORE against it.
 * `notifiedAt` marks the restock mail as sent: notify-once is "only
 * rows with notifiedAt IS NULL are ever mailed".
 */
export const backInStockSubscriptions = sqliteTable(
  "back_in_stock_subscriptions",
  {
    id: text("id").primaryKey(),
    variantId: text("variant_id")
      .notNull()
      .references(() => shopProductVariants.id, { onDelete: "cascade" }),
    email: text("email").notNull(),
    locale: text("locale").notNull().default("en"),
    createdAt: text("created_at").notNull(),
    notifiedAt: text("notified_at"),
    /** Random capability for the confirm + unsubscribe links (0039). */
    token: text("token"),
    /** Set once the owner confirmed (double opt-in); only these are mailed. */
    confirmedAt: text("confirmed_at"),
  },
  (t) => ({
    variantEmailIdx: uniqueIndex("back_in_stock_variant_email_idx").on(
      t.variantId,
      t.email,
    ),
    variantPendingIdx: index("back_in_stock_variant_pending_idx").on(
      t.variantId,
      t.notifiedAt,
    ),
    tokenUq: uniqueIndex("back_in_stock_token_uq")
      .on(t.token)
      .where(sql`${t.token} IS NOT NULL`),
  }),
);

export type BackInStockSubscription =
  typeof backInStockSubscriptions.$inferSelect;
