import { Decimal } from '@tugeel/shared/money';
import type { FinLedgerLines } from '../../../finance-core';
import { byDocument } from './ledger-reports.service';

type Line = FinLedgerLines['rows'][number];

const line = (over: Partial<Line> & { lineId: number }): Line => ({
  entryId: over.lineId,
  entryNumber: `J-${over.lineId}`,
  entryDate: '2026-12-12',
  entryDescription: '',
  lineDescription: null,
  system: 'BTO',
  sourceDocType: 'SUPPLIER_RETURN',
  sourceDocId: '7:1',
  documentId: null,
  documentNumber: null,
  sourceDocNo: 'БМ3-1',
  documentAttributes: {},
  partyId: '5',
  partyName: 'Нийлүүлэгч',
  debit: new Decimal(0),
  credit: new Decimal(0),
  counters: [],
  balanceAfter: new Decimal(0),
  actor: { kind: 'STAFF', ref: 'user:1', label: 'Нягтлан' },
  ...over,
});

describe('byDocument (owner 2026-12-12: one line per document)', () => {
  it('merges the parts of one document and keeps the balance after the last', () => {
    const rows = byDocument([
      line({
        lineId: 1,
        sourceDocId: '7:1',
        debit: new Decimal(198000),
        counters: ['C:610101'],
        balanceAfter: new Decimal(198000),
      }),
      line({
        lineId: 2,
        sourceDocId: '7:2',
        debit: new Decimal(1968000),
        counters: ['C:150101'],
        balanceAfter: new Decimal(2166000),
      }),
      line({
        lineId: 3,
        sourceDocId: '8:1',
        debit: new Decimal(294000),
        counters: ['C:150101'],
        balanceAfter: new Decimal(2460000),
      }),
    ]);
    expect(rows).toHaveLength(2);
    expect(rows[0]?.debit.toFixed(2)).toBe('2166000.00');
    expect(rows[0]?.counters).toEqual(['C:150101', 'C:610101']);
    expect(rows[0]?.balanceAfter.toFixed(2)).toBe('2166000.00');
    expect(rows[1]?.lineId).toBe(3);
  });

  it("keeps a receipt's padaan discount as its own line under the receipt", () => {
    const rows = byDocument([
      line({
        lineId: 1,
        sourceDocType: 'GOODS_RECEIPT',
        sourceDocId: '288',
        credit: new Decimal(17112000),
        balanceAfter: new Decimal(-17112000),
      }),
      line({
        lineId: 2,
        sourceDocType: 'GOODS_RECEIPT',
        sourceDocId: '288',
        lineDescription: 'Падааны хөнгөлөлт',
        debit: new Decimal(387000),
        balanceAfter: new Decimal(-16725000),
      }),
    ]);
    expect(rows).toHaveLength(2);
    expect(rows[0]?.credit.toFixed(0)).toBe('17112000');
    expect(rows[0]?.debit.toFixed(0)).toBe('0');
    expect(rows[1]?.debit.toFixed(0)).toBe('387000');
    expect(rows[1]?.lineDescription).toBe('Падааны хөнгөлөлт');
  });

  it('merges stock entries by document type and id, never vouchers', () => {
    const stock = byDocument([
      line({ lineId: 1, sourceDocType: 'STOCK', sourceDocId: 'GI:12:100', credit: new Decimal(5) }),
      line({ lineId: 2, sourceDocType: 'STOCK', sourceDocId: 'GI:12:101', credit: new Decimal(6) }),
      line({ lineId: 3, sourceDocType: 'STOCK', sourceDocId: 'GR:12:102', credit: new Decimal(7) }),
    ]);
    expect(stock.map((row) => row.credit.toFixed(0))).toEqual(['11', '7']);
    const vouchers = byDocument([
      line({ lineId: 1, system: 'FIN', sourceDocType: 'RECEIPT', sourceDocId: '1' }),
      line({ lineId: 2, system: 'FIN', sourceDocType: 'RECEIPT', sourceDocId: '1' }),
    ]);
    expect(vouchers).toHaveLength(2);
  });

  it('does not merge across days or parties', () => {
    const rows = byDocument([
      line({ lineId: 1 }),
      line({ lineId: 2, entryDate: '2026-12-13' }),
      line({ lineId: 3, entryDate: '2026-12-13', partyId: '6' }),
    ]);
    expect(rows).toHaveLength(3);
  });
});
