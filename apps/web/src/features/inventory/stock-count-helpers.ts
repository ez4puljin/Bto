import { countSharesComplete, splitByPercent } from '@tugeel/shared/inventory';
import { Decimal } from '@tugeel/shared/money';
import { formatMnt, formatQty } from '@/lib/money';
import {
  type StockCountPartyKind,
  type StockCountShareInput,
  type StockCountSettlement,
  type StockCountSettlementInput,
} from './counts-api';

// What the count's screens share that is not a component (ADR-0176).

/** A difference with its sign: «+2», «-3», «0». */
export const signedQty = (value: string) =>
  value.startsWith('-') || new RegExp('^0(\\.0+)?$').test(value)
    ? formatQty(value)
    : `+${formatQty(value)}`;

export interface SettlementDraft {
  accountCode: string;
  kind: '' | StockCountPartyKind;
  partyId: number | null;
  name: string;
  charged: boolean;
}

export const draftOf = (settlement: StockCountSettlement | null): SettlementDraft => ({
  accountCode: settlement?.accountCode ?? '',
  kind: settlement?.party?.kind ?? '',
  partyId: settlement?.party?.id ?? null,
  name: settlement?.party?.name ?? '',
  charged: settlement?.charged ?? false,
});

export const inputOf = (draft: SettlementDraft): StockCountSettlementInput => ({
  accountCode: draft.accountCode || null,
  party:
    draft.kind === ''
      ? null
      : draft.kind === 'OTHER'
        ? { kind: 'OTHER', name: draft.name.trim() }
        : { kind: draft.kind, id: draft.partyId },
  charged: draft.kind !== '' && draft.charged,
});

/** A chosen kind names its party. */
export const draftValid = (draft: SettlementDraft): boolean =>
  draft.kind === '' || (draft.kind === 'OTHER' ? draft.name.trim() !== '' : draft.partyId !== null);

/** One supplier's block of the count sheet: its products and what they differ by (ADR-0177). */
export interface SheetGroup<Row> {
  supplierId: number | null;
  supplierName: string | null;
  rows: Row[];
  surplusQty: string;
  surplusAmount: string;
  shortageQty: string;
  shortageAmount: string;
  netQty: string;
  netAmount: string;
}

interface SheetRowLike {
  supplierId: number | null;
  supplierName: string | null;
  differenceQty: string | null;
  differenceAmount: string | null;
}

/** Rows already ordered by supplier, cut into one block per supplier with its sums. */
export function groupBySupplier<Row extends SheetRowLike>(rows: readonly Row[]): SheetGroup<Row>[] {
  const groups: SheetGroup<Row>[] = [];
  for (const row of rows) {
    const last = groups.at(-1);
    if (!last || last.supplierId !== row.supplierId) {
      groups.push({
        ...sumsOf([row]),
        supplierId: row.supplierId,
        supplierName: row.supplierName,
        rows: [row],
      });
      continue;
    }
    last.rows.push(row);
    Object.assign(last, sumsOf(last.rows));
  }
  return groups;
}

/** How the sheet's products are cut into blocks (ADR-0281): by main supplier or by counter. */
export const SHEET_GROUPINGS = ['SUPPLIER', 'COUNTER'] as const;
export type SheetGrouping = (typeof SHEET_GROUPINGS)[number];

/** One block of the sheet, whatever it is grouped by; `name` null: no supplier, nobody counted. */
export interface ViewGroup<Row> {
  key: string;
  name: string | null;
  rows: Row[];
  surplusQty: string;
  surplusAmount: string;
  shortageQty: string;
  shortageAmount: string;
  netQty: string;
  netAmount: string;
}

interface CountedRowLike extends SheetRowLike {
  counters: readonly { userId: number; name: string }[];
}

/** Who counted a row, as one block's name: «Бат, Дорж» when two counted it. */
export function countersName(row: { counters: readonly { name: string }[] }): string | null {
  const names = [...new Set(row.counters.map((counter) => counter.name))].sort((a, b) =>
    a.localeCompare(b, 'mn'),
  );
  return names.length === 0 ? null : names.join(', ');
}

/**
 * Rows ordered by supplier, cut into blocks by supplier or by who counted them (ADR-0281): a
 * product two people counted stands in their shared block; one nobody counted comes last.
 */
export function groupSheet<Row extends CountedRowLike>(
  rows: readonly Row[],
  by: SheetGrouping,
): ViewGroup<Row>[] {
  if (by === 'SUPPLIER') {
    return groupBySupplier(rows).map(({ supplierId, supplierName, ...rest }) => ({
      ...rest,
      key: String(supplierId ?? 'none'),
      name: supplierName,
    }));
  }
  const named = rows.map((row) => ({ row, name: countersName(row) }));
  named.sort((a, b) => {
    if (a.name === b.name) return 0;
    if (a.name === null) return 1;
    if (b.name === null) return -1;
    return a.name.localeCompare(b.name, 'mn');
  });
  const groups: ViewGroup<Row>[] = [];
  for (const { row, name } of named) {
    const last = groups.at(-1);
    if (last && last.name === name) {
      last.rows.push(row);
      continue;
    }
    groups.push({ key: name ?? 'none', name, rows: [row], ...sumsOf([row]) });
  }
  for (const group of groups) Object.assign(group, sumsOf(group.rows));
  return groups;
}

/** «Бат 12, Дорж 8»: who counted a product, each with their number. */
export function countersLine(row: { counters: readonly { name: string; qty: string }[] }): string {
  return row.counters.map((counter) => `${counter.name} ${formatQty(counter.qty)}`).join(', ');
}

/** What rows differ by: the surplus, the shortage and the net, in pieces and in money. */
export function sumsOf(rows: readonly SheetRowLike[]) {
  let surplusQty = new Decimal(0);
  let surplusAmount = new Decimal(0);
  let shortageQty = new Decimal(0);
  let shortageAmount = new Decimal(0);
  for (const row of rows) {
    if (row.differenceQty === null) continue;
    const qty = new Decimal(row.differenceQty);
    const amount = new Decimal(row.differenceAmount ?? '0');
    if (qty.gt(0)) {
      surplusQty = surplusQty.plus(qty);
      surplusAmount = surplusAmount.plus(amount);
    } else if (qty.lt(0)) {
      shortageQty = shortageQty.plus(qty);
      shortageAmount = shortageAmount.plus(amount);
    }
  }
  return {
    surplusQty: surplusQty.toFixed(),
    surplusAmount: surplusAmount.toFixed(2),
    shortageQty: shortageQty.toFixed(),
    shortageAmount: shortageAmount.toFixed(2),
    netQty: surplusQty.plus(shortageQty).toFixed(),
    netAmount: surplusAmount.plus(shortageAmount).toFixed(2),
  };
}

/** A money difference with its sign: «+361,200», «-153,920». */
export const signedMnt = (value: string) =>
  value.startsWith('-') || new RegExp('^0(\\.0+)?$').test(value)
    ? formatMnt(value)
    : `+${formatMnt(value)}`;

/** The sheet's query in the print page's address (ADR-0177). */
export function sheetSearch(query: {
  filter: string;
  q?: string;
  supplierId?: number;
  categoryId?: number;
  segmentId?: number;
  group?: SheetGrouping;
}): string {
  const params = new URLSearchParams({ filter: query.filter });
  if (query.group === 'COUNTER') params.set('group', query.group);
  if (query.q) params.set('q', query.q);
  if (query.supplierId) params.set('supplierId', String(query.supplierId));
  if (query.categoryId) params.set('categoryId', String(query.categoryId));
  if (query.segmentId) params.set('segmentId', String(query.segmentId));
  return params.toString();
}

// ADR-0369: the rows of employees bearing a count's difference by percent.

export interface ShareRow {
  key: number;
  userId: number | null;
  name: string;
  percent: string;
}

let nextKey = 1;
export const newShareRow = (percent = ''): ShareRow => ({
  key: nextKey++,
  userId: null,
  name: '',
  percent,
});

/** Every row names a distinct employee and the percents make exactly 100. */
export function sharesValid(rows: readonly ShareRow[]): boolean {
  const ids = rows.map((row) => row.userId);
  if (ids.some((id) => id === null)) return false;
  if (new Set(ids).size !== ids.length) return false;
  return countSharesComplete(rows.map((row) => row.percent.trim()));
}

export function sharesInput(rows: readonly ShareRow[]): StockCountShareInput[] {
  return rows.flatMap((row) =>
    row.userId === null ? [] : [{ userId: row.userId, percent: row.percent.trim() }],
  );
}

/** Equal parts with two decimals; the first rows take the leftover hundredths. */
export function equalPercents(count: number): string[] {
  const parts = splitByPercent(
    10_000,
    Array.from({ length: count }, () => new Decimal(100).div(count)),
  );
  return parts.map((part) =>
    part
      .div(100)
      .toFixed(2)
      .replace(/\.?0+$/, ''),
  );
}
