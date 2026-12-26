/**
 * Transfer-slip settings (site_settings `shop.payments.slips`, JSON).
 * Pure: parsing and defaults only; reads/writes live in
 * slip-service.server.ts. Provider credentials are NOT here: they are
 * Worker secrets (or encrypted DB secrets) in the secrets registry.
 */
import { SLIP_MAX_AGE_HOURS } from "./slip-verify";

export const SLIP_SETTINGS_KEY = "shop.payments.slips";

export const DEFAULT_SLIP_RETENTION_DAYS = 365;
export const MIN_SLIP_RETENTION_DAYS = 30;
export const MAX_SLIP_RETENTION_DAYS = 1825;
export const MAX_SLIP_AGE_HOURS = 168;

export type SlipSettings = {
  /** Customers may upload a slip on a direct-PromptPay order. */
  uploadsEnabled: boolean;
  /**
   * A slip the provider fully confirmed (exact amount, right receiver,
   * date fits) pays the order without a person. Off = every slip waits
   * for staff.
   */
  autoApprove: boolean;
  /** Slip images are deleted this many days after upload (PDPA). */
  retentionDays: number;
  /** Oldest slip a provider may confirm. */
  maxAgeHours: number;
};

export const DEFAULT_SLIP_SETTINGS: SlipSettings = {
  uploadsEnabled: false,
  autoApprove: false,
  retentionDays: DEFAULT_SLIP_RETENTION_DAYS,
  maxAgeHours: SLIP_MAX_AGE_HOURS,
};

const intIn = (v: unknown, min: number, max: number, dflt: number) => {
  const n = Number(v);
  return Number.isInteger(n) && n >= min && n <= max ? n : dflt;
};

/** Normalise whatever is stored (or posted). Never throws. */
export function parseSlipSettings(raw: unknown): SlipSettings {
  let value = raw;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return { ...DEFAULT_SLIP_SETTINGS };
    }
  }
  if (!value || typeof value !== "object") return { ...DEFAULT_SLIP_SETTINGS };
  const v = value as Record<string, unknown>;
  return {
    uploadsEnabled: v.uploadsEnabled === true,
    autoApprove: v.autoApprove === true,
    retentionDays: intIn(
      v.retentionDays,
      MIN_SLIP_RETENTION_DAYS,
      MAX_SLIP_RETENTION_DAYS,
      DEFAULT_SLIP_RETENTION_DAYS,
    ),
    maxAgeHours: intIn(
      v.maxAgeHours,
      1,
      MAX_SLIP_AGE_HOURS,
      SLIP_MAX_AGE_HOURS,
    ),
  };
}

// ─── Upload limits ──────────────────────────────────────────

export const SLIP_MAX_BYTES = 5 * 1024 * 1024;
export const SLIP_MIME_TYPES = ["image/jpeg", "image/png", "image/webp"];

/**
 * The image type from its first bytes, never from the client's
 * Content-Type. Null for anything that is not JPEG, PNG or WebP.
 */
export function sniffSlipImage(bytes: Uint8Array): string | null {
  if (
    bytes.length >= 3 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff
  ) {
    return "image/jpeg";
  }
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "image/png";
  }
  if (
    bytes.length >= 12 &&
    String.fromCharCode(...bytes.slice(0, 4)) === "RIFF" &&
    String.fromCharCode(...bytes.slice(8, 12)) === "WEBP"
  ) {
    return "image/webp";
  }
  return null;
}
