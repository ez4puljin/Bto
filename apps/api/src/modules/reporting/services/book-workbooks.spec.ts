import mn from '@tugeel/shared/i18n/mn.json';
import ExcelJS from 'exceljs';
import { stockBalanceWorkbook, stockDocumentsWorkbook } from './book-workbooks';
import type { StockBalanceRow } from './stock-balance.service';
import type { StockDocumentRow } from './stock-documents.service';

const period = { from: '2026-12-01', to: '2026-12-12', truncated: false };
const labels = mn.reports.books.columns;

async function readWorkbook(buffer: Buffer) {
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(buffer as unknown as ArrayBuffer);
  const sheet = book.worksheets[0]!;
  const headers = sheet.getRow(1).values as string[];
  const column = (name: string) =>
    sheet.getRows(2, sheet.rowCount - 1)?.map((row) => row.getCell(headers.indexOf(name)).value);
  return { headers, column };
}

describe('stock report exports', () => {
  it('keeps balances and costs once while separating bonus units, including fractional receipts', async () => {
    const totals = { openingValue: '50', inValue: '100', outValue: '20', closingValue: '130' };
    const row: StockBalanceRow = {
      productId: 1,
      sku: '001',
      name: 'Rice',
      unit: 'kg',
      categoryId: null,
      categoryName: null,
      warehouseId: 1,
      warehouseName: 'Store',
      openingQty: '5',
      inQty: '10.3',
      freeInQty: '0.1',
      outQty: '2',
      closingQty: '13.3',
      ...totals,
    };
    const { column } = await readWorkbook(
      await stockBalanceWorkbook({ ...period, by: 'warehouse', rows: [row], totals }),
    );
    expect(column(labels.warehouse)).toEqual(['Store', 'Store']);
    expect(column(labels.sku)).toEqual(['001', '001']);
    expect(column(labels.name)).toEqual(['Rice', 'Урамшуулал']);
    expect(column(labels.inQty)).toEqual([10.2, 0.1]);
    expect(column(labels.inValue)).toEqual([100, null]);
    expect(column(labels.openingQty)).toEqual([5, null]);
    expect(column(labels.outQty)).toEqual([2, null]);
    expect(column(labels.closingQty)).toEqual([13.3, null]);
    expect(column(labels.closingValue)).toEqual([130, null]);

    const hidden = { openingValue: null, inValue: null, outValue: null, closingValue: null };
    const restricted = await readWorkbook(
      await stockBalanceWorkbook({
        ...period,
        by: 'product',
        rows: [{ ...row, ...hidden }],
        totals: hidden,
      }),
    );
    expect(restricted.headers).not.toContain(labels.warehouse);
    expect(restricted.headers).not.toContain(labels.inValue);
    expect(restricted.column(labels.inQty)).toEqual([10.2, 0.1]);
    expect(restricted.column(labels.closingQty)).toEqual([13.3, null]);
  });

  it('places a bonus beneath its document and keeps free-only and ordinary receipts distinct', async () => {
    const row: StockDocumentRow = {
      docType: 'GR',
      docId: 1,
      number: 'R1',
      date: period.from,
      note: 'Rice',
      reason: null,
      sourceWarehouse: null,
      destWarehouse: null,
      authorName: 'Bat',
      partyKind: 'SUPPLIER',
      partyId: 1,
      partyName: 'Supplier',
      invoiceId: null,
      inQty: '12',
      freeInQty: '2',
      outQty: '0',
      inValue: null,
      outValue: null,
      total: null,
      net: null,
    };
    const { headers, column } = await readWorkbook(
      await stockDocumentsWorkbook({
        ...period,
        rows: [
          row,
          { ...row, docId: 2, number: 'R2', inQty: '2' },
          { ...row, docId: 3, number: 'R3', freeInQty: '0' },
        ],
        totals: { inValue: null, outValue: null, total: '0', net: '0' },
      }),
    );
    expect(headers).not.toContain(labels.inValue);
    expect(headers.at(-1)).toBe(labels.author);
    expect(column(labels.author)).toEqual(['Bat', 'Bat', 'Bat', 'Bat', 'Bat']);
    expect(column(labels.number)).toEqual(['R1', 'R1', 'R2', 'R2', 'R3']);
    expect(column(labels.description)).toEqual([
      'Rice',
      'Урамшуулал',
      'Rice',
      'Урамшуулал',
      'Rice',
    ]);
    expect(column(labels.inQty)).toEqual([10, 2, null, 2, 12]);
    expect(column(labels.outQty)).toEqual([0, null, 0, null, 0]);
  });
});
