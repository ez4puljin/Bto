/**
 * Erkhet's inventory transactions as its list «Бараа материал» shows them (`inventory/trs/`): a
 * page holds 100 lines in `var items = [ … ];`, each one line of a stock document on one account,
 * with its warehouse, item, count and price. Read for the October replay
 * (`tools/erkhet-replay`). Pure
 * functions: nothing here reaches Erkhet.
 */
import { ErkhetPageError, readAmount, scriptItems } from './erkhet.journal';

/** One line of an inventory document as Erkhet lists it. */
export interface ErkhetInventoryLine {
  /** Erkhet's line id, unique across the list. */
  recordId: number;
  /** Erkhet's document: the lines of one sale, receipt or move share it. */
  trId: number;
  /** `YYYY-MM-DD`. */
  date: string;
  /** Erkhet's document kind: -29 a sale, -4 a receipt, -5 a move out, -26 a return, … */
  kind: number;
  /** The account the line is on («150101», «510101», …). */
  accountCode: string;
  /** The warehouse («Заал», «Бөөний агуулах», …). */
  location: string;
  itemCode: string;
  itemName: string;
  /** Scale 4, as Erkhet counts it; never negative. */
  count: string;
  /** Before VAT, scale 4. */
  unitPrice: string;
  /** Scale 2. */
  debit: string;
  credit: string;
  discount: string;
  totalWithVat: string;
  /** The party: a customer, a supplier, or the store section a move goes to. */
  party: string;
  description: string;
  billNumber: string;
  /** The other side's accounts as Erkhet writes them («кт:311004, дт:120105»). */
  relAccounts: string;
  user: string;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

const text = (value: unknown): string =>
  typeof value === 'string' ? value.trim() : typeof value === 'number' ? String(value) : '';

function whole(value: unknown, what: string): number {
  const number = typeof value === 'number' ? value : Number.parseInt(text(value), 10);
  if (!Number.isSafeInteger(number)) throw new ErkhetPageError(`a line has no ${what}`);
  return number;
}

/** A plain decimal (`10.0000000000000`, `4090.909090909091`) to scale 4, half up. */
export function readQuantity(value: unknown): string {
  const raw = text(value).replace(/[\s,]/g, '');
  if (raw === '') return '0.0000';
  const match = /^(-?)(\d{1,13})(?:\.(\d+))?$/.exec(raw);
  if (!match) throw new ErkhetPageError('a count or price of the list is not a number');
  const digits = `${match[2] ?? '0'}${(match[3] ?? '').padEnd(5, '0').slice(0, 5)}`;
  let scaled = BigInt(digits.slice(0, -1));
  if (Number.parseInt(digits.slice(-1), 10) >= 5) scaled += 1n;
  const out = scaled.toString().padStart(5, '0');
  const value4 = `${out.slice(0, -4)}.${out.slice(-4)}`;
  return match[1] === '-' && scaled !== 0n ? `-${value4}` : value4;
}

/** The lines of one page in the page's order; an empty array for a page past the end. */
export function readInventoryPage(html: string): ErkhetInventoryLine[] {
  const items = scriptItems(html);
  if (items === null) throw new ErkhetPageError('the page holds no `var items`');
  return items.map((item) => {
    if (typeof item !== 'object' || item === null) {
      throw new ErkhetPageError('a row of `var items` is not an object');
    }
    const row = item as Record<string, unknown>;
    const date = text(row.date);
    if (!ISO_DATE.test(date)) throw new ErkhetPageError('a line of the list has no date');
    return {
      recordId: whole(row.record_id, 'record_id'),
      trId: whole(row.tr__id, 'tr__id'),
      date,
      kind: whole(row.kind, 'kind'),
      accountCode: text(row.full_code),
      location: text(row.inv_location__name),
      itemCode: text(row.inventory__code),
      itemName: text(row.inventory__name),
      count: readQuantity(row.count),
      unitPrice: readQuantity(row.unit_price),
      debit: readAmount(row.debit_text),
      credit: readAmount(row.credit_text),
      discount: readAmount(row.discount),
      totalWithVat: readAmount(row.total_with_vat),
      party: text(row.customer__name),
      description: text(row.description),
      billNumber: text(row.bill_number),
      relAccounts: text(row.rel_accounts),
      user: text(row.tr__user),
    };
  });
}
