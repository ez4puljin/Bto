import { Decimal } from '@tugeel/shared/money';

// «Хөрвүүлэлт» (ADR-0309): the phone's draft of what an order's goods are turned into, and the
// checks before it is saved. Pure, tested without a phone.

/** A quantity as the server takes it: up to three decimals. */
export const QTY = /^\d{1,11}(\.\d{1,3})?$/;

export interface DraftOutput {
  productId: number;
  name: string;
  unitName: string;
  price: string | null;
  qty: string;
}

export interface DraftGroup {
  /** The saved group's id, or a negative number for one made on the phone. */
  key: number;
  productIds: number[];
  outputs: DraftOutput[];
}

/** A typed quantity the server would take: a number above zero. */
export function validQty(text: string): boolean {
  return QTY.test(text) && !/^0+(\.0+)?$/.test(text);
}

/** A comma typed on a phone's number pad is the decimal point. */
export function typedQty(text: string): string {
  return text.replace(',', '.').trim();
}

/** Why the draft cannot be saved yet, or `null`. */
export function draftProblem(groups: readonly DraftGroup[]): 'EMPTY_GROUP' | 'BAD_QTY' | null {
  if (groups.some((group) => group.productIds.length === 0 || group.outputs.length === 0)) {
    return 'EMPTY_GROUP';
  }
  if (groups.some((group) => group.outputs.some((output) => !validQty(output.qty)))) {
    return 'BAD_QTY';
  }
  return null;
}

/** Which conversion (counted from 1) each good is in. */
export function groupNumbers(groups: readonly DraftGroup[]): Map<number, number> {
  const numbers = new Map<number, number>();
  groups.forEach((group, index) => {
    for (const productId of group.productIds) numbers.set(productId, index + 1);
  });
  return numbers;
}

/** Quantity × price in whole tugrik, or `null` without a price or a usable quantity. */
export function amountOf(qty: string, price: string | null): string | null {
  return price === null || !QTY.test(qty) ? null : new Decimal(qty).times(price).toFixed(0);
}

/** How the quantity now differs from what was first ordered: fewer, more, or the same (`null`). */
export function changeOf(
  orderedQty: string | null,
  qty: string,
): { kind: 'added' } | { kind: 'less' | 'more'; by: string } | null {
  if (orderedQty === null) return { kind: 'added' };
  const difference = new Decimal(qty).minus(orderedQty);
  if (difference.isZero()) return null;
  return { kind: difference.isNegative() ? 'less' : 'more', by: difference.abs().toFixed() };
}

/** The body of the save. */
export function groupsBody(groups: readonly DraftGroup[]) {
  return {
    groups: groups.map((group) => ({
      productIds: group.productIds,
      outputs: group.outputs.map((output) => ({ productId: output.productId, qty: output.qty })),
    })),
  };
}
