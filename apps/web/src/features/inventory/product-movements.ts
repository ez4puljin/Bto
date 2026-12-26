import { Decimal } from '@tugeel/shared/money';
import { formatUbMinute, formatUbTime } from '@/lib/dayjs';

// «Барааны тайлан» of a count's product, on the screen and on paper.

interface MovementLike {
  date: string;
  doneAt: string;
  docType: string;
  inQty: string;
  outQty: string;
}

/** Whether a movement was done on another day than the one it counts on (ADR-0407, late papers). */
export const doneAnotherDay = (line: Pick<MovementLike, 'date' | 'doneAt'>) =>
  !formatUbMinute(line.doneAt).startsWith(line.date);

/** «16:42», or «2026-12-26 16:42» when that is not the movement's own day. */
export const doneTime = (line: Pick<MovementLike, 'date' | 'doneAt'>) =>
  doneAnotherDay(line) ? formatUbMinute(line.doneAt) : formatUbTime(line.doneAt);

/** The kinds of document in a report with their number of movements, in their order of appearance. */
export function movementTypes(lines: readonly MovementLike[]): { type: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const line of lines) counts.set(line.docType, (counts.get(line.docType) ?? 0) + 1);
  return [...counts].map(([type, count]) => ({ type, count }));
}

/** What the shown movements brought in and took out. */
export function movementSums(lines: readonly MovementLike[]) {
  let inQty = new Decimal(0);
  let outQty = new Decimal(0);
  for (const line of lines) {
    inQty = inQty.plus(line.inQty);
    outQty = outQty.plus(line.outQty);
  }
  return { inQty: inQty.toFixed(), outQty: outQty.toFixed() };
}

/** The printable page of a report as the window shows it. */
export function movementsPrintHref(
  query: { productId: number; from: string; to: string; warehouseId?: number; type?: string },
  pdf: boolean,
): string {
  const params = new URLSearchParams({
    productId: String(query.productId),
    from: query.from,
    to: query.to,
  });
  if (query.warehouseId) params.set('warehouseId', String(query.warehouseId));
  if (query.type) params.set('type', query.type);
  if (pdf) params.set('pdf', '1');
  return `/inventory/product-movements/print?${params.toString()}`;
}
