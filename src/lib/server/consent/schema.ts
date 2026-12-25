/**
 * PDPA consent v2 tables (migration 0054). See ./index.ts.
 */
import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

/**
 * Append-only consent log: one row per decision. Purpose and channel
 * columns are 1/0, or NULL when the decision did not cover them (a
 * checkout opt-in says nothing about analytics cookies).
 */
export const consentEvents = sqliteTable(
  "consent_events",
  {
    id: text("id").primaryKey(),
    /** `user:<id>`, `email:<sha256>` or `anon:<id>`; retention groups by it. */
    subjectKey: text("subject_key").notNull(),
    userId: text("user_id"),
    anonId: text("anon_id"),
    /** SHA-256 of the normalised email (never the email itself). */
    emailHash: text("email_hash"),
    analytics: integer("analytics", { mode: "boolean" }),
    marketing: integer("marketing", { mode: "boolean" }),
    personalisation: integer("personalisation", { mode: "boolean" }),
    channelEmail: integer("channel_email", { mode: "boolean" }),
    channelLine: integer("channel_line", { mode: "boolean" }),
    channelSms: integer("channel_sms", { mode: "boolean" }),
    /** `granted` (all covered values on), `withdrawn` (all off), `partial`. */
    action: text("action", {
      enum: ["granted", "withdrawn", "partial"],
    }).notNull(),
    policyVersion: text("policy_version").notNull(),
    source: text("source", {
      enum: ["banner", "footer", "account", "checkout", "unsubscribe", "admin"],
    }).notNull(),
    /** Keyed hash of the requester's IP (forms/hashIp), never the IP. */
    ipHash: text("ip_hash"),
    createdAt: text("created_at").notNull(),
  },
  (t) => ({
    subjectIdx: index("consent_events_subject_idx").on(
      t.subjectKey,
      t.createdAt,
    ),
    createdIdx: index("consent_events_created_idx").on(t.createdAt),
    userIdx: index("consent_events_user_idx").on(t.userId),
    emailIdx: index("consent_events_email_idx").on(t.emailHash),
  }),
);

/**
 * Current per-channel marketing consent, keyed by normalised email so a
 * guest checkout and a signed-in account share one record. Every channel
 * defaults to opted out.
 */
export const customerMarketingConsent = sqliteTable(
  "customer_marketing_consent",
  {
    email: text("email").primaryKey(),
    userId: text("user_id"),
    emailOptIn: integer("email_opt_in", { mode: "boolean" })
      .notNull()
      .default(false),
    lineOptIn: integer("line_opt_in", { mode: "boolean" })
      .notNull()
      .default(false),
    smsOptIn: integer("sms_opt_in", { mode: "boolean" })
      .notNull()
      .default(false),
    policyVersion: text("policy_version"),
    source: text("source"),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => ({
    userIdx: index("customer_marketing_consent_user_idx").on(t.userId),
  }),
);
