import { Decimal } from '@tugeel/shared/money';
import type { EdgeCustomer } from '@tugeel/shared/pos';

/** What is left to take on credit as the till says it: nothing once the limit is passed. */
export const leftOf = (available: string): string =>
  Decimal.max(new Decimal(available), 0).toFixed(2);

/**
 * ADR-0408: how much of this credit is over what the customer may still take (the limit less the
 * balance on 120101); null when it fits or the customer has no limit.
 */
export function excessOf(customer: EdgeCustomer | null, amount: Decimal): Decimal | null {
  if (!customer || customer.available === null) return null;
  const excess = amount.minus(leftOf(customer.available));
  return excess.gt(0) ? excess : null;
}
