import type { PaidAmount } from './book-api';
import {
  asCost,
  formatScaled,
  marginText,
  parseScaled,
  qtyText,
  type SalesReport,
  type SalesRow,
} from './product-sales-cube';

/**
 * The groups of «Борлуулалт /Бараагаар/» with their sums: the screen's table and the Excel of a
 * grouped report both draw these.
 */

export interface SalesTotals {
  /** The pieces together, null when the products are counted in different units. */
  qty: string | null;
  sales: string;
  returns: string;
  /** With VAT, as on the paper. */
  gross: string;
  cost: string | null;
  profit: string | null;
  paid: readonly PaidAmount[];
}

export interface SalesGroup {
  /** One per group and outer group (the table's and the address's key). */
  key: string;
  name: string;
  rows: SalesRow[];
  totals: SalesTotals;
  /** The outer group it stands under («Давхар бүлэглэл»), null without one. */
  over: { key: string; name: string } | null;
}

/** A payment's amount in a row's split, null without one. */
export function paidOf(paid: readonly PaidAmount[], key: string): string | null {
  return paid.find((p) => p.key === key)?.amount ?? null;
}

const MONEY_FIELDS = ['sales', 'returns', 'gross', 'cost', 'profit'] as const;

/** The rows' sums; `costs` says whether the reader sees costs. */
export function sumOf(rows: readonly SalesRow[], costs: boolean): SalesTotals {
  const sums = { sales: 0n, returns: 0n, gross: 0n, cost: 0n, profit: 0n };
  const paid = new Map<string, bigint>();
  const units = new Set<string | null>();
  let qty = 0n;
  for (const row of rows) {
    for (const field of MONEY_FIELDS) sums[field] += parseScaled(row[field] ?? '0', 2);
    for (const { key, amount } of row.paid) {
      paid.set(key, (paid.get(key) ?? 0n) + parseScaled(amount, 2));
    }
    units.add(row.unit);
    qty += parseScaled(row.qty, 3);
  }
  const text = (value: bigint) => formatScaled(value, 2, 2);
  return {
    qty: units.size === 1 ? qtyText(qty) : null,
    sales: text(sums.sales),
    returns: text(sums.returns),
    gross: text(sums.gross),
    cost: costs ? text(sums.cost) : null,
    profit: costs ? text(sums.profit) : null,
    paid: [...paid].map(([key, amount]) => ({ key, amount: text(amount) })),
  };
}

/** The gross margin of sums in percent, null without costs or sales. */
export function marginOf(sums: Pick<SalesTotals, 'sales' | 'profit'>): string | null {
  if (sums.profit === null) return null;
  return marginText(asCost(parseScaled(sums.profit, 2)), parseScaled(sums.sales, 2));
}

/** The groups' order: by name, the customer app and «… -гүй» last. */
function groupRank(key: string): number {
  return key === 'NONE' ? 2 : key === 'APP' ? 1 : 0;
}

/**
 * The report's rows in their groups: by name, the customers by what they bought (the largest
 * first), and under an outer grouping each outer group's together. One nameless group without a
 * grouping.
 */
export function salesGroups(report: SalesReport): SalesGroup[] {
  const costs = report.totals.cost !== null;
  if (report.by === 'none') {
    return [
      { key: '', name: '', rows: report.rows, totals: sumOf(report.rows, costs), over: null },
    ];
  }
  const map = new Map<string, SalesRow[]>();
  for (const row of report.rows) {
    const key = `${row.group ?? 'NONE'}|${row.over ?? ''}`;
    const rows = map.get(key);
    if (rows) rows.push(row);
    else map.set(key, [row]);
  }
  const groups = [...map].map(([key, rows]) => {
    const [first] = rows as [SalesRow];
    return {
      key: first.over === null ? (first.group ?? 'NONE') : key,
      group: first.group ?? 'NONE',
      name: first.groupName ?? '',
      rows,
      totals: sumOf(rows, costs),
      over: first.over === null ? null : { key: first.over, name: first.overName ?? '' },
    };
  });
  const byGross = (a: SalesGroup, b: SalesGroup) => {
    const [x, y] = [parseScaled(a.totals.gross, 2), parseScaled(b.totals.gross, 2)];
    return x === y ? 0 : y > x ? 1 : -1;
  };
  return groups
    .sort(
      (a, b) =>
        groupRank(a.over?.key ?? '') - groupRank(b.over?.key ?? '') ||
        (a.over?.name ?? '').localeCompare(b.over?.name ?? '', 'mn') ||
        (a.over?.key ?? '').localeCompare(b.over?.key ?? '') ||
        groupRank(a.group) - groupRank(b.group) ||
        (report.by === 'customer' ? byGross(a, b) : 0) ||
        a.name.localeCompare(b.name, 'mn'),
    )
    .map(({ key, name, rows, totals, over }) => ({ key, name, rows, totals, over }));
}

/** The sums of each outer group, by its key. */
export function overTotals(
  groups: readonly SalesGroup[],
  costs: boolean,
): Map<string, SalesTotals> {
  const rows = new Map<string, SalesRow[]>();
  for (const { over, rows: own } of groups) {
    if (!over) continue;
    const all = rows.get(over.key) ?? [];
    for (const row of own) all.push(row);
    rows.set(over.key, all);
  }
  return new Map([...rows].map(([key, all]) => [key, sumOf(all, costs)]));
}
