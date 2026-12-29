import type { ProductSalesPayment } from './book-api';
import {
  type Cell,
  COLOURS,
  type PaperParts,
  paperSheet,
  type Row,
  type Style,
  SIZE,
  SMALL,
  StyleBook,
} from './book-excel';
import { workbookOf } from '@/lib/xlsx';
import {
  marginOf,
  overTotals,
  paidOf,
  type SalesGroup,
  type SalesTotals,
} from './product-sales-groups';

/**
 * The Excel of «Борлуулалт /Бараагаар/» grouped by customer, or of its summary (owner 2026-12-29):
 * one sheet with a line per customer and one with each customer's products, folded by Excel's own
 * «+» / «−». Every row of the report is in it, whatever the screen draws; amounts are numbers.
 */

/** The words of the file, from the catalog. */
export interface SalesExcelLabels {
  summarySheet: string;
  productsSheet: string;
  /** What a line of the summary is («Харилцагч»). */
  group: string;
  products: string;
  sku: string;
  name: string;
  unit: string;
  qty: string;
  avgPrice: string;
  gross: string;
  sales: string;
  returns: string;
  cost: string;
  profit: string;
  margin: string;
  total: string;
}

type Value = { text: string } | { number: string | null; decimals: number };

const MONEY = 2;
const text = (value: string | null): Value => ({ text: value ?? '' });
const money = (value: string | null): Value => ({ number: value, decimals: MONEY });
const count = (value: string | null): Value => ({
  number: value,
  decimals: value?.includes('.') ? MONEY : 0,
});

/** The cells of one row; `span` merges the first cells of a group's or the total's label. */
function cells(values: readonly Value[], style: Style, span = 1): Cell[] {
  return values.map((value, at) => {
    const number = 'number' in value;
    return {
      column: at === 0 ? 0 : at + span - 1,
      span: at === 0 ? span : 1,
      rows: 1,
      runs: number || !value.text ? [] : [{ text: value.text, bold: false }],
      ...(number && value.number !== null ? { number: value.number } : {}),
      style: {
        valign: 'center',
        wrap: true,
        bottom: 'hair',
        right: 'hair',
        ...(at === 0 ? { left: 'group' as const } : {}),
        ...style,
        align: number ? 'right' : 'left',
        ...(number ? { decimals: value.decimals } : {}),
      },
    };
  });
}

function headRow(labels: readonly string[], textColumns: number): Row {
  return {
    height: 30,
    cells: labels.map((label, column) => ({
      column,
      span: 1,
      rows: 1,
      runs: [{ text: label, bold: false }],
      style: {
        size: SMALL,
        bold: true,
        fill: COLOURS.head,
        valign: 'bottom',
        wrap: true,
        bottom: 'head',
        right: 'hair',
        ...(column === 0 ? { left: 'group' as const } : {}),
        align: column < textColumns ? 'left' : 'right',
      },
    })),
  };
}

const GROUP: Style = { size: SIZE, bold: true, top: 'group' };
const OVER: Style = { size: SIZE, bold: true, top: 'rule', fill: COLOURS.open };
const TOTAL: Style = { size: SIZE, bold: true, top: 'rule', bottom: 'double' };
const PLAIN: Style = { size: SIZE };

/** The workbook of the grouped report. */
export function salesWorkbook(input: {
  parts: PaperParts;
  groups: readonly SalesGroup[];
  totals: SalesTotals;
  payments: readonly ProductSalesPayment[];
  /** The amounts with VAT stand beside the net ones. */
  gross: boolean;
  labels: SalesExcelLabels;
}): Blob {
  const { parts, groups, totals, payments, labels } = input;
  const costs = totals.cost !== null;
  const over = overTotals(groups, costs);
  const styles = new StyleBook();

  /** The amounts every row ends with, in the head's order. */
  const amounts = (row: Omit<SalesTotals, 'qty'>, margin: string | null): Value[] => [
    ...(input.gross ? [money(row.gross)] : []),
    money(row.sales),
    money(row.returns),
    ...(costs
      ? [money(row.cost), money(row.profit), { number: margin, decimals: MONEY } as Value]
      : []),
    ...payments.map((payment) => money(paidOf(row.paid, payment.key))),
  ];
  const amountLabels = [
    ...(input.gross ? [labels.gross] : []),
    labels.sales,
    labels.returns,
    ...(costs ? [labels.cost, labels.profit, labels.margin] : []),
    ...payments.map((payment) => payment.name),
  ];

  /** A label's row over the groups that share an outer group, before the first of them. */
  const overRow = (at: number, row: (name: string, sums: SalesTotals) => Row): Row[] => {
    const own = groups[at]?.over;
    if (!own || groups[at - 1]?.over?.key === own.key) return [];
    const sums = over.get(own.key);
    return sums ? [row(own.name, sums)] : [];
  };

  const summary = groups.flatMap((group, at) => [
    ...overRow(at, (name, sums) => ({
      cells: cells([text(name), count(sums.qty), ...amounts(sums, marginOf(sums))], OVER, 2),
    })),
    {
      cells: cells(
        [
          text(group.name),
          count(String(group.rows.length)),
          count(group.totals.qty),
          ...amounts(group.totals, marginOf(group.totals)),
        ],
        PLAIN,
      ),
    },
  ]);
  const products = groups.flatMap((group, at) => [
    ...overRow(at, (name, sums) => ({
      cells: cells(
        [text(name), count(sums.qty), text(''), ...amounts(sums, marginOf(sums))],
        OVER,
        3,
      ),
    })),
    {
      cells: cells(
        [
          text(group.name),
          count(group.totals.qty),
          text(''),
          ...amounts(group.totals, marginOf(group.totals)),
        ],
        GROUP,
        3,
      ),
    },
    ...group.rows.map((row) => ({
      folds: true,
      cells: cells(
        [
          text(row.sku),
          text(row.name),
          text(row.unit),
          count(row.qty),
          money(row.avgPrice),
          ...amounts(row, row.margin),
        ],
        PLAIN,
      ),
    })),
  ]);
  const end = (values: Value[], span: number): Row => ({ cells: cells(values, TOTAL, span) });
  return workbookOf(
    [
      paperSheet(
        parts,
        {
          name: labels.summarySheet,
          columns: 3 + amountLabels.length,
          landscape: true,
          head: [headRow([labels.group, labels.products, labels.qty, ...amountLabels], 1)],
          body: [
            ...summary,
            end([text(labels.total), count(totals.qty), ...amounts(totals, marginOf(totals))], 2),
          ],
        },
        styles,
      ),
      paperSheet(
        parts,
        {
          name: labels.productsSheet,
          columns: 5 + amountLabels.length,
          landscape: true,
          head: [
            headRow(
              [labels.sku, labels.name, labels.unit, labels.qty, labels.avgPrice, ...amountLabels],
              3,
            ),
          ],
          body: [
            ...products,
            end(
              [
                text(labels.total),
                count(totals.qty),
                text(''),
                ...amounts(totals, marginOf(totals)),
              ],
              3,
            ),
          ],
        },
        styles,
      ),
    ],
    styles.xml(),
  );
}
