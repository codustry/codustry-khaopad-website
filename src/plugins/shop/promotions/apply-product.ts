/**
 * Stage 2: product class — `amount_off_products`, `buy_x_get_y`, and
 * `spend_tiers` with targets.
 *
 * Every function takes the lines still free in this combination
 * (`claimed` lines already carry another product discount: one product
 * discount per line, as Shopify does) and returns allocations in input
 * line order. Allocations never exceed a line's net.
 */
import { allocateDiscount } from "../totals";
import { zeroAllocations } from "./allocate";
import { lineMatches, percentOf, valueAmount } from "./targets";
import type {
  BxgyReward,
  EngineLine,
  LineAllocation,
  PromotionConditions,
  PromotionValue,
  TargetSet,
} from "./types";

export type ProductResult = {
  amountSatang: number;
  lineAllocations: LineAllocation[];
};

const net = (l: EngineLine) => l.unitPriceSatang * l.quantity;

/** Allocate `amount` across `entitled` in proportion to their net. */
function spread(
  lines: EngineLine[],
  entitled: EngineLine[],
  amount: number,
): LineAllocation[] {
  const shares = new Map(
    allocateDiscount(
      entitled.map((l) => ({ id: l.id, amountSatang: net(l) })),
      amount,
    ).map((a) => [a.id, a.discountAllocatedSatang]),
  );
  return lines.map((l) => ({ lineId: l.id, satang: shares.get(l.id) ?? 0 }));
}

export function entitledLines(
  lines: EngineLine[],
  targets: TargetSet | null | undefined,
  claimed: ReadonlySet<string>,
): EngineLine[] {
  return lines.filter((l) => !claimed.has(l.id) && lineMatches(targets, l));
}

/**
 * `amount_off_products`: the value applies to the entitled lines only.
 * A fixed amount "on each item" is min(fixed, unit price) per unit; a
 * percent is taken once over the entitled net (then the cap) and spread
 * by largest remainder, so it rounds once, like the order stage.
 */
export function applyAmountOffProducts(
  value: PromotionValue,
  targets: TargetSet | null | undefined,
  conditions: PromotionConditions | null | undefined,
  lines: EngineLine[],
  claimed: ReadonlySet<string>,
): ProductResult | null {
  const entitled = entitledLines(lines, targets, claimed);
  const units = entitled.reduce((s, l) => s + l.quantity, 0);
  if (units === 0) return null;
  if (conditions?.minQuantity != null && units < conditions.minQuantity)
    return null;
  const base = entitled.reduce((s, l) => s + net(l), 0);
  if (value.kind === "fixed" && value.appliesOnEachItem) {
    const each = value.fixedSatang ?? 0;
    const allocations = lines.map((l) => ({
      lineId: l.id,
      satang: entitled.includes(l)
        ? Math.min(each, l.unitPriceSatang) * l.quantity
        : 0,
    }));
    return {
      amountSatang: allocations.reduce((s, a) => s + a.satang, 0),
      lineAllocations: allocations,
    };
  }
  const amountSatang = valueAmount(value, base);
  return {
    amountSatang,
    lineAllocations: spread(lines, entitled, amountSatang),
  };
}

type Unit = { lineId: string; price: number; isBuy: boolean; isGet: boolean };

/**
 * `buy_x_get_y`: repeat while the cart holds a full set — the
 * prerequisite (X units, or units worth at least the amount, taken from
 * the most expensive) and Y reward units (taken from the cheapest), no
 * unit used twice — up to `usesPerOrderLimit` times. Each reward unit
 * gets `percent` off its own price, half up. Units of claimed lines can
 * still count towards the prerequisite but are never rewarded.
 */
export function applyBuyXGetY(
  buys: NonNullable<PromotionConditions["buys"]>,
  reward: BxgyReward,
  usesPerOrderLimit: number | null | undefined,
  lines: EngineLine[],
  claimed: ReadonlySet<string>,
): ProductResult | null {
  const units: Unit[] = [];
  for (const l of lines) {
    if (l.isGift) continue;
    const isBuy = lineMatches(buys.items, l);
    const isGet = !claimed.has(l.id) && lineMatches(reward.items, l);
    if (!isBuy && !isGet) continue;
    for (let i = 0; i < l.quantity; i++)
      units.push({ lineId: l.id, price: l.unitPriceSatang, isBuy, isGet });
  }
  // Deterministic order: price DESC, then line id.
  units.sort(
    (a, b) =>
      b.price - a.price ||
      (a.lineId < b.lineId ? -1 : a.lineId > b.lineId ? 1 : 0),
  );
  const used = new Array<boolean>(units.length).fill(false);
  const perLine = new Map<string, number>();
  const limit = usesPerOrderLimit ?? Number.POSITIVE_INFINITY;
  let applications = 0;
  while (applications < limit) {
    // Prerequisite, from the most expensive unused buy units.
    const takenBuys: number[] = [];
    let count = 0;
    let value = 0;
    const needQty = buys.quantity ?? null;
    const needAmount = buys.amountSatang ?? null;
    for (let i = 0; i < units.length; i++) {
      if (used[i] || !units[i].isBuy) continue;
      if (needQty != null && count >= needQty) break;
      if (needQty == null && needAmount != null && value >= needAmount) break;
      takenBuys.push(i);
      count++;
      value += units[i].price;
    }
    const metQty = needQty == null || count >= needQty;
    const metAmount = needAmount == null || value >= needAmount;
    if (!metQty || !metAmount || takenBuys.length === 0) break;
    for (const i of takenBuys) used[i] = true;
    // Reward, from the cheapest unused get units.
    const takenGets: number[] = [];
    for (let i = units.length - 1; i >= 0; i--) {
      if (takenGets.length >= reward.quantity) break;
      if (used[i] || !units[i].isGet) continue;
      takenGets.push(i);
    }
    if (takenGets.length < reward.quantity) {
      for (const i of takenBuys) used[i] = false;
      break;
    }
    for (const i of takenGets) {
      used[i] = true;
      const off = percentOf(units[i].price, reward.percent);
      perLine.set(units[i].lineId, (perLine.get(units[i].lineId) ?? 0) + off);
    }
    applications++;
  }
  if (applications === 0) return null;
  const lineAllocations = lines.map((l) => ({
    lineId: l.id,
    satang: perLine.get(l.id) ?? 0,
  }));
  return {
    amountSatang: lineAllocations.reduce((s, a) => s + a.satang, 0),
    lineAllocations,
  };
}

/** Highest tier whose threshold the cart meets (thresholds ascending). */
export function pickTier(
  tiers: NonNullable<PromotionConditions["tiers"]>,
  subtotal: number,
  units: number,
): PromotionValue | null {
  let best: PromotionValue | null = null;
  for (const t of tiers) {
    const okSub =
      t.minSubtotalSatang == null || subtotal >= t.minSubtotalSatang;
    const okQty = t.minQuantity == null || units >= t.minQuantity;
    if (okSub && okQty) best = t.value;
  }
  return best;
}

export function emptyProductResult(lines: EngineLine[]): ProductResult {
  return { amountSatang: 0, lineAllocations: zeroAllocations(lines) };
}
