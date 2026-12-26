/**
 * Reads and writes the direct-PromptPay settings (site_settings, JSON).
 * Server-only: imported from request handlers, never the client graph.
 */
import {
  PROMPTPAY_DIRECT_SETTINGS_KEY,
  parsePromptpayDirectSettings,
  type PromptpayDirectSettings,
} from "./promptpay-direct";

export async function readPromptpayDirectSettings(
  d1: D1Database,
): Promise<PromptpayDirectSettings> {
  try {
    const row = await d1
      .prepare(`SELECT value FROM site_settings WHERE key = ?1`)
      .bind(PROMPTPAY_DIRECT_SETTINGS_KEY)
      .first<{ value: string }>();
    return parsePromptpayDirectSettings(row?.value ?? null);
  } catch {
    // A missing table or a read error means "not set up", never a 500.
    return parsePromptpayDirectSettings(null);
  }
}

export async function savePromptpayDirectSettings(
  d1: D1Database,
  settings: PromptpayDirectSettings,
): Promise<void> {
  const now = new Date().toISOString();
  await d1
    .prepare(
      `INSERT INTO site_settings (key, value, updated_at) VALUES (?1, ?2, ?3)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    )
    .bind(
      PROMPTPAY_DIRECT_SETTINGS_KEY,
      JSON.stringify(parsePromptpayDirectSettings(settings)),
      now,
    )
    .run();
}
