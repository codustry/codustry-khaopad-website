/**
 * Pure rules for the order page's actions, kept out of the component so
 * they can be tested.
 */

export type PrimaryActionKind = "fulfil" | "deliver" | "payLink";

/**
 * The order's one primary action. On phones it is the only Fulfil /
 * Deliver control (the in-card buttons are hidden below `sm`), so moving
 * the parcel always wins over "Copy pay link": a cash-on-delivery order
 * ships while still pending.
 */
export function primaryActionKind(state: {
  canFulfil: boolean;
  canDeliver: boolean;
  payLinkOffered: boolean;
}): PrimaryActionKind | null {
  if (state.canFulfil) return "fulfil";
  if (state.canDeliver) return "deliver";
  if (state.payLinkOffered) return "payLink";
  return null;
}

/**
 * How the customer pays after opening the pay link: direct PromptPay is
 * a transfer plus a slip staff review; every other online provider
 * confirms by itself.
 */
export function payLinkHelpKind(
  providerName: string | null | undefined,
): "slip" | "provider" {
  return providerName === "promptpay_direct" ? "slip" : "provider";
}
