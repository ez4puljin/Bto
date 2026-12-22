import mn from '@tugeel/shared/i18n/mn.json';
import { Decimal } from '@tugeel/shared/money';
import {
  type ExcelColumn,
  type ExcelRow,
  tableWorkbook,
} from '../../../common/excel/table-workbook';
import type { ProductSalesReport } from './product-sales.service';
import type { StockBalanceReport } from './stock-balance.service';
import type { StockDocumentsReport } from './stock-documents.service';

const L = mn.reports.books.columns;
const NO_BOOLEANS = { yes: '', no: '' };
const text = (name: string): ExcelColumn => ({ name, kind: 'text' });
const number = (name: string): ExcelColumn => ({ name, kind: 'number' });
const date = (name: string): ExcelColumn => ({ name, kind: 'date' });

/** Only split the incoming quantity. Balances, costs and outgoing quantities belong to the main row. */
function receiptRows(
  row: { inQty: string; freeInQty: string },
  main: (qty: string | null) => ExcelRow,
  bonus: (qty: string) => ExcelRow,
): ExcelRow[] {
  const free = new Decimal(row.freeInQty);
  if (free.isZero()) return [main(row.inQty)];
  const paid = new Decimal(row.inQty).minus(free);
  return [main(paid.isZero() ? null : paid.toFixed()), bonus(row.freeInQty)];
}

/** «Бараа материалын үлдэгдлийн тайлан» as an Excel sheet (values only with the cost right). */
export function stockBalanceWorkbook(report: StockBalanceReport): Promise<Buffer> {
  const values = report.totals.closingValue !== null;
  const byWarehouse = report.by === 'warehouse';
  const columns: ExcelColumn[] = [
    ...(byWarehouse ? [text(L.warehouse)] : []),
    text(L.sku),
    text(L.name),
    text(L.unit),
    text(L.category),
    number(L.openingQty),
    ...(values ? [number(L.openingValue)] : []),
    number(L.inQty),
    ...(values ? [number(L.inValue)] : []),
    number(L.outQty),
    ...(values ? [number(L.outValue)] : []),
    number(L.closingQty),
    ...(values ? [number(L.closingValue)] : []),
  ];
  const rows = report.rows.flatMap((row) => {
    const product = [...(byWarehouse ? [row.warehouseName] : []), row.sku];
    return receiptRows(
      row,
      (qty) => [
        ...product,
        row.name,
        row.unit,
        row.categoryName,
        row.openingQty,
        ...(values ? [row.openingValue] : []),
        qty,
        ...(values ? [row.inValue] : []),
        row.outQty,
        ...(values ? [row.outValue] : []),
        row.closingQty,
        ...(values ? [row.closingValue] : []),
      ],
      (qty) => [
        ...product,
        L.freeInQty,
        row.unit,
        row.categoryName,
        null,
        ...(values ? [null] : []),
        qty,
      ],
    );
  });
  return tableWorkbook(
    `${mn.reports.books.titles.stockBalance} ${report.from} – ${report.to}`,
    NO_BOOLEANS,
    (sheet) => Promise.resolve(sheet.addRows(columns, rows)),
  );
}

/** «Борлуулалт /Бараагаар/» as an Excel sheet. */
export function productSalesWorkbook(report: ProductSalesReport): Promise<Buffer> {
  const costs = report.totals.cost !== null;
  // A category is a column already; a location, brand, segment or author gets one in front.
  const groupColumn = report.by === 'none' || report.by === 'category' ? null : report.by;
  const amountOf = (paid: readonly { key: string; amount: string }[], key: string) =>
    paid.find((p) => p.key === key)?.amount ?? null;
  const columns: ExcelColumn[] = [
    ...(groupColumn ? [text(L[groupColumn])] : []),
    text(L.sku),
    text(L.name),
    text(L.unit),
    text(L.category),
    number(L.qty),
    number(L.avgPrice),
    number(L.sales),
    number(L.returns),
    ...(costs ? [number(L.cost), number(L.profit), number(L.margin)] : []),
    ...report.payments.map((payment) => number(payment.name)),
  ];
  // Each location's products stand together, as on the screen (the sort keeps the rows' order).
  const sorted =
    report.by === 'warehouse'
      ? [...report.rows].sort((a, b) => (a.groupName ?? '').localeCompare(b.groupName ?? '', 'mn'))
      : report.rows;
  const rows: ExcelRow[] = sorted.map((row) => [
    ...(groupColumn ? [row.groupName] : []),
    row.sku,
    row.name,
    row.unit,
    row.categoryName,
    row.qty,
    row.avgPrice,
    row.sales,
    row.returns,
    ...(costs ? [row.cost, row.profit, row.margin] : []),
    ...report.payments.map((payment) => amountOf(row.paid, payment.key)),
  ]);
  return tableWorkbook(
    `${mn.reports.books.titles.productSales} ${report.from} – ${report.to}`,
    NO_BOOLEANS,
    (sheet) => Promise.resolve(sheet.addRows(columns, rows)),
  );
}

/** «Бараа материалын тайлан /баримтаар/» as an Excel sheet. */
export function stockDocumentsWorkbook(report: StockDocumentsReport): Promise<Buffer> {
  const values = report.totals.inValue !== null;
  const types = mn.reports.books.docTypes;
  const columns: ExcelColumn[] = [
    text(L.number),
    date(L.date),
    text(L.docType),
    text(L.description),
    text(L.party),
    number(L.inQty),
    number(L.outQty),
    ...(values ? [number(L.inValue), number(L.outValue)] : []),
    number(L.total),
    number(L.net),
    text(L.author),
  ];
  const rows = report.rows.flatMap((row) => {
    const document = [row.number, row.date, types[row.docType]];
    const description =
      [
        row.sourceWarehouse && row.destWarehouse
          ? `${row.sourceWarehouse} → ${row.destWarehouse}`
          : null,
        row.note,
      ]
        .filter(Boolean)
        .join(' · ') || null;
    return receiptRows(
      row,
      (qty) => [
        ...document,
        description,
        row.partyName,
        qty,
        row.outQty,
        ...(values ? [row.inValue, row.outValue] : []),
        row.total,
        row.net,
        row.authorName,
      ],
      (qty) => [
        ...document,
        L.freeInQty,
        row.partyName,
        qty,
        null,
        ...(values ? [null, null] : []),
        null,
        null,
        row.authorName,
      ],
    );
  });
  return tableWorkbook(
    `${mn.reports.books.titles.stockDocuments} ${report.from} – ${report.to}`,
    NO_BOOLEANS,
    (sheet) => Promise.resolve(sheet.addRows(columns, rows)),
  );
}
