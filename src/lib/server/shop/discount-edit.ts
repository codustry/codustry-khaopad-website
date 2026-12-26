/**
 * Editing a v1 ("simple") discount code after it was created: its
 * value, schedule, limits and note. The code itself, its method and its
 * kind stay fixed, because redemptions and carts already refer to them.
 *
 * Pure: FormData in, a column patch (or the first problem) out, so the
 * rules are unit-tested without a database.
 */
import { parseBahtToSatang } from "$plugins/shop/money";
import { isoToWallClock, wallClockToIso } from "./promotion-form";

export type SimpleCodeKind = "percent" | "fixed_satang" | "free_shipping";

export type SimpleCodePatch = {
  valuePercent?: number;
  valueSatang?: number;
  startsAt: string | null;
  endsAt: string | null;
  maxRedemptions: number | null;
  maxPerCustomer: number | null;
  minOrderSatang: number | null;
  description: string | null;
};

/**
 * The stored row, as the edit form was prefilled from it. A field the
 * admin left as prefilled keeps its stored value exactly, so saving an
 * untouched form never rewrites data: a start time keeps its seconds
 * (the form shows minutes), a limit of 0 stays 0 (it means "no more
 * uses", not "no limit"), a minimum order of 0 stays 0, and a note keeps
 * its stored whitespace.
 */
export type SimpleCodeStored = {
  valuePercent: number | null;
  valueSatang: number | null;
  startsAt: string | null;
  endsAt: string | null;
  maxRedemptions: number | null;
  maxPerCustomer: number | null;
  minOrderSatang: number | null;
  description: string | null;
};

export type SimpleCodeEditError =
  | "value_percent"
  | "value_baht"
  | "date"
  | "date_order"
  | "limit"
  | "min_order";

function str(fd: FormData, key: string): string {
  return String(fd.get(key) ?? "").trim();
}

/** Blank = no limit; otherwise a whole number of at least 1. */
function limit(raw: string): number | null | undefined {
  if (!raw) return null;
  if (!/^\d+$/.test(raw)) return undefined;
  const n = Number(raw);
  return n >= 1 ? n : null;
}

export function parseSimpleCodeEdit(
  fd: FormData,
  kind: SimpleCodeKind,
  stored?: SimpleCodeStored,
):
  | { ok: true; patch: SimpleCodePatch }
  | { ok: false; error: SimpleCodeEditError } {
  const descRaw = str(fd, "description");
  const patch: SimpleCodePatch = {
    startsAt: null,
    endsAt: null,
    maxRedemptions: null,
    maxPerCustomer: null,
    minOrderSatang: null,
    description:
      stored && descRaw === (stored.description ?? "").trim()
        ? stored.description
        : descRaw.slice(0, 200) || null,
  };

  if (kind === "percent") {
    const raw = str(fd, "value_percent");
    const pct = Number(raw);
    if (
      stored &&
      stored.valuePercent != null &&
      raw !== "" &&
      pct === stored.valuePercent
    ) {
      patch.valuePercent = stored.valuePercent;
    } else {
      if (!Number.isFinite(pct) || pct <= 0 || pct > 100)
        return { ok: false, error: "value_percent" };
      patch.valuePercent = pct;
    }
  } else if (kind === "fixed_satang") {
    const satang = parseBahtToSatang(str(fd, "value_baht"));
    if (stored && stored.valueSatang != null && satang === stored.valueSatang) {
      patch.valueSatang = stored.valueSatang;
    } else {
      if (satang === null || satang <= 0)
        return { ok: false, error: "value_baht" };
      patch.valueSatang = satang;
    }
  }

  const date = (raw: string, prev: string | null | undefined) => {
    if (!raw) return null;
    // Unchanged: the field still shows the stored time floored to the
    // minute, so keep the stored string (with its seconds) as it is.
    if (prev && raw === isoToWallClock(prev)) return prev;
    return wallClockToIso(raw);
  };
  const startsRaw = str(fd, "starts_at");
  const endsRaw = str(fd, "ends_at");
  patch.startsAt = date(startsRaw, stored?.startsAt);
  patch.endsAt = date(endsRaw, stored?.endsAt);
  if ((startsRaw && !patch.startsAt) || (endsRaw && !patch.endsAt))
    return { ok: false, error: "date" };
  if (
    patch.startsAt &&
    patch.endsAt &&
    new Date(patch.endsAt).getTime() <= new Date(patch.startsAt).getTime()
  )
    return { ok: false, error: "date_order" };

  const keptLimit = (raw: string, prev: number | null | undefined) =>
    prev != null && raw === String(prev) ? prev : limit(raw);
  const total = keptLimit(str(fd, "max_redemptions"), stored?.maxRedemptions);
  const perCustomer = keptLimit(
    str(fd, "max_per_customer"),
    stored?.maxPerCustomer,
  );
  if (total === undefined || perCustomer === undefined)
    return { ok: false, error: "limit" };
  patch.maxRedemptions = total;
  patch.maxPerCustomer = perCustomer;

  const minRaw = str(fd, "min_order_baht");
  if (minRaw) {
    const min = parseBahtToSatang(minRaw);
    if (min === null) return { ok: false, error: "min_order" };
    patch.minOrderSatang =
      stored && stored.minOrderSatang != null && min === stored.minOrderSatang
        ? stored.minOrderSatang
        : min > 0
          ? min
          : null;
  }
  return { ok: true, patch };
}

/**
 * Whether saving `patch` (and `active`) would change the stored row. An
 * unchanged save writes nothing, so the row (and its updated_at) stays
 * byte-identical.
 */
export function simpleCodeChanged(
  stored: SimpleCodeStored & { active: boolean },
  patch: SimpleCodePatch,
  active: boolean,
): boolean {
  if (stored.active !== active) return true;
  for (const [key, value] of Object.entries(patch) as Array<
    [keyof SimpleCodePatch, unknown]
  >) {
    if (stored[key] !== value) return true;
  }
  return false;
}
