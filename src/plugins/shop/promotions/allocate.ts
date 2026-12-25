/**
 * Allocation: spread a goods discount over lines with the same
 * largest-remainder method the totals engine uses (`allocateDiscount`),
 * so Σ allocations equals the amount exactly and ties break the same
 * way (remainder DESC, line id ASC).
 */
import { allocateDiscount } from "../totals";
import type { EngineLine, LineAllocation } from "./types";

/**
 * Allocate `amount` across `entitled` lines in proportion to their net
 * (unit × qty), returning one entry per line of `allLines`, in input
 * order (0 for lines that aren't entitled).
 */
export function allocateAcross(
  allLines: EngineLine[],
  entitled: ReadonlySet<string>,
  amount: number,
): LineAllocation[] {
  const shares = new Map(
    allocateDiscount(
      allLines
        .filter((l) => entitled.has(l.id))
        .map((l) => ({
          id: l.id,
          amountSatang: l.unitPriceSatang * l.quantity,
        })),
      amount,
    ).map((a) => [a.id, a.discountAllocatedSatang]),
  );
  return allLines.map((l) => ({ lineId: l.id, satang: shares.get(l.id) ?? 0 }));
}

export function zeroAllocations(allLines: EngineLine[]): LineAllocation[] {
  return allLines.map((l) => ({ lineId: l.id, satang: 0 }));
}
