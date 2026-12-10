import { Decimal } from '@tugeel/shared/money';
import type { IssueDetail } from './api';

/** A «Хүнд тооцох» issue: its lines are priced at the sale price and charged to the party. */
export const isDamageCharge = (detail: IssueDetail | null) =>
  detail?.expenseTypeCode === 'DAMAGE_CHARGE';

/** Whether the API sent the costs (only to holders of inventory.costs.manage). */
export const hasCosts = (detail: IssueDetail | null) =>
  detail !== null &&
  (detail.total !== undefined || detail.lines.some((line) => line.unitCost !== undefined));

/** A supplier return whose prices the API sent (cost holders, owner 2026-12-08). */
export const hasReturnPrices = (detail: IssueDetail | null) =>
  detail !== null &&
  detail.recipientKind === 'SUPPLIER' &&
  detail.lines.some((line) => line.returnUnitPrice !== undefined);

/** The warehouses whose part left: their lines are frozen (ADR-0117 #1). */
export function postedWarehouses(detail: IssueDetail | null): ReadonlySet<number> {
  return new Set(
    (detail?.confirmations ?? []).filter((row) => !row.unchanged).map((row) => row.warehouseId),
  );
}

/** A typed price as a Decimal, or null when it is empty or not a number ≥ 0. */
export function parsePrice(text: string): Decimal | null {
  const clean = text.replace(/[\s,₮]/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(clean)) return null;
  return new Decimal(clean);
}

/**
 * The price a line starts with, per entered unit: a «Хүнд тооцох» line's frozen sale price, a
 * supplier return's price, else the cost the books took once the line's warehouse confirmed it
 * (cost holders only); else empty.
 */
export function startPrice(detail: IssueDetail, line: IssueDetail['lines'][number]): string {
  const amount = isDamageCharge(detail)
    ? line.saleAmount
    : (line.returnAmount ?? line.amount ?? null);
  if (!amount) return '';
  return new Decimal(amount).dividedBy(line.enteredQty).toDecimalPlaces(2).toString();
}
