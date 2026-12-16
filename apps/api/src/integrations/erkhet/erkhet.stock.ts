/**
 * Erkhet's stock report «Бараа материалын тайлан /өртгөөр/» as its «Тайлан авах» button writes it
 * (`inventory/report/generate/`, by location and account): a location's heading row, an account's
 * heading row, then one row per item with its code, its name and nine numbers (the opening count and
 * amount, what came in, what went out, the closing count and amount, and the unit cost). Erkhet
 * writes a count below zero as a negative number. Pure functions: nothing here reaches Erkhet.
 */
import { ErkhetPageError, readAmount } from './erkhet.journal';

/** One item's closing stock at one location, summed over the accounts it stands on. */
export interface ErkhetStockBalance {
  /** Erkhet's location code («01», «03», …). */
  location: string;
  itemCode: string;
  itemName: string;
  /** Scale 2 as the report writes it, signed. */
  qty: string;
  /** Scale 2, signed. */
  amount: string;
}

const ENTITIES: Readonly<Record<string, string>> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&#x27;': "'",
  '&nbsp;': ' ',
};

function cellText(html: string): string {
  return html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&(?:amp|lt|gt|quot|nbsp|#39|#x27);/g, (entity) => ENTITIES[entity] ?? entity)
    .replace(/\s+/g, ' ')
    .trim();
}

/** Code, name, then nine numbers. */
const ITEM_CELLS = 11;
const CLOSING_QTY = 8;
const CLOSING_AMOUNT = 9;

function cents(amount: string): bigint {
  const negative = amount.startsWith('-');
  const [whole = '0', fraction = '00'] = amount.replace('-', '').split('.');
  const value = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0').slice(0, 2));
  return negative ? -value : value;
}

function fromCents(value: bigint): string {
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const text = `${abs / 100n}.${(abs % 100n).toString().padStart(2, '0')}`;
  return negative && abs !== 0n ? `-${text}` : text;
}

/**
 * Every item row of the report with its location's code. An item that stands under two accounts of
 * one location is one balance, its counts and amounts summed. An item row before any location
 * heading is not the report; neither is a report without a single location.
 */
export function readStockReport(html: string): ErkhetStockBalance[] {
  const sums = new Map<string, { row: ErkhetStockBalance; qty: bigint; amount: bigint }>();
  let location: string | null = null;
  let locations = 0;
  for (const row of html.matchAll(/<tr([^>]*)>([\s\S]*?)<\/tr>/gi)) {
    const group = /igroup="([a-z_]+)"/.exec(row[1] ?? '')?.[1];
    if (group === undefined) continue;
    const cells = [...(row[2] ?? '').matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((cell) =>
      cellText(cell[1] ?? ''),
    );
    if (group === 'inv_location_id') {
      location = cells[0] ?? '';
      if (location === '') throw new ErkhetPageError('a location of the stock report has no code');
      locations += 1;
      continue;
    }
    if (group !== 'inventory_id') continue;
    if (location === null) throw new ErkhetPageError('an item row stands before any location');
    if (cells.length !== ITEM_CELLS) {
      throw new ErkhetPageError('an item row of the stock report has an unexpected shape');
    }
    const itemCode = cells[0] ?? '';
    if (itemCode === '') throw new ErkhetPageError('an item row of the stock report has no code');
    const key = `${location}\u0000${itemCode}`;
    const qty = cents(readAmount(cells[CLOSING_QTY] ?? ''));
    const amount = cents(readAmount(cells[CLOSING_AMOUNT] ?? ''));
    const known = sums.get(key);
    if (known) {
      known.qty += qty;
      known.amount += amount;
    } else {
      sums.set(key, {
        row: { location, itemCode, itemName: cells[1] ?? '', qty: '0.00', amount: '0.00' },
        qty,
        amount,
      });
    }
  }
  if (locations === 0) throw new ErkhetPageError('the stock report holds no location');
  return [...sums.values()].map(({ row, qty, amount }) => ({
    ...row,
    qty: fromCents(qty),
    amount: fromCents(amount),
  }));
}
