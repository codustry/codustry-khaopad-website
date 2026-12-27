/**
 * Which payment methods checkout offers, in display order (v5.1 SF-01).
 *
 * A method is listed only when it can take the payment: PromptPay QR and
 * card need a configured gateway, direct PromptPay needs the owner's
 * PromptPay ID, cash on delivery needs the address and zone rules to
 * allow it. Thai shoppers see PromptPay first (the dominant local rail);
 * everyone else sees card first.
 */
export type CheckoutMethod = "promptpay" | "card" | "promptpay_direct" | "cod";

export type MethodAvailability = {
  locale: string;
  gateway: { promptpay: boolean; card: boolean };
  promptpayDirect: boolean;
  /** COD allowed for this address and total. */
  cod: boolean;
};

export function offeredMethods(a: MethodAvailability): CheckoutMethod[] {
  const order: CheckoutMethod[] =
    a.locale === "th"
      ? ["promptpay", "promptpay_direct", "card", "cod"]
      : ["card", "promptpay", "promptpay_direct", "cod"];
  return order.filter((method) => {
    switch (method) {
      case "promptpay":
        return a.gateway.promptpay;
      case "card":
        return a.gateway.card;
      case "promptpay_direct":
        return a.promptpayDirect;
      case "cod":
        return a.cod;
    }
  });
}

/**
 * Keep the shopper's choice while it is still offered; otherwise move to
 * the first offered method. With nothing offered the choice stays as is
 * and checkout disables the Pay button.
 */
export function pickMethod(
  current: CheckoutMethod,
  offered: CheckoutMethod[],
): CheckoutMethod {
  if (offered.includes(current) || offered.length === 0) return current;
  return offered[0];
}
