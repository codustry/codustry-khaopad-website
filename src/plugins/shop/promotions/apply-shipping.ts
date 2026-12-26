/**
 * Stage 4: shipping class (`free_shipping`). The amount is the shipping
 * charge; nothing is allocated to goods lines (a free-shipping discount
 * pays for shipping, so goods keep their full refundable value).
 */
import { zeroAllocations } from "./allocate";
import type { EngineInput, LineAllocation } from "./types";

export function applyFreeShipping(input: EngineInput): {
  shippingSatang: number;
  lineAllocations: LineAllocation[];
} {
  return {
    shippingSatang: Math.max(0, input.shipping?.satang ?? 0),
    lineAllocations: zeroAllocations(input.lines),
  };
}
