import { Decimal } from '@tugeel/shared/money';
import type { FinLedgerLines } from '../../../finance-core';
import { byDocument, finalReceipts } from './ledger-reports.service';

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

describe('finalReceipts (ADR-0424: a receipt in one line at what it came to)', () => {
  const opening = new Decimal(-1000);
  const receipt = (
    lineId: number,
    docId: string,
    side: { debit?: number; credit?: number },
    over: Partial<Line> = {},
  ) =>
    line({
      lineId,
      sourceDocType: docId.includes(':') ? 'RECEIPT_RECOST' : 'GOODS_RECEIPT',
      sourceDocId: docId,
      sourceDocNo: `R-${docId.replace(':', '/')}`,
      debit: new Decimal(side.debit ?? 0),
      credit: new Decimal(side.credit ?? 0),
      counters: ['D:150101'],
      ...over,
    });
  const discount = { lineDescription: 'Падааны хөнгөлөлт', counters: ['C:520202'] };
  const seen = (rows: ReturnType<typeof finalReceipts>) =>
    rows.map((row) => [
      row.sourceDocNo,
      row.debit.toFixed(2),
      row.credit.toFixed(2),
      row.balanceAfter.toFixed(2),
    ]);

  // R-20261226-0040 as it stood in the books on 2026-12-28, a payment posted between its parts.
  const lines = [
    receipt(1, '820', { credit: 3899000 }, { counters: ['D:150101', 'D:310101'] }),
    receipt(2, '820', { debit: 155960 }, discount),
    line({
      lineId: 3,
      system: 'FIN',
      sourceDocType: 'PAYMENT',
      sourceDocId: '5',
      sourceDocNo: null,
      debit: new Decimal(500),
    }),
    receipt(4, '820:3', { debit: 427200 }),
    receipt(5, '820:4', { debit: 213600 }),
    receipt(6, '820:5', { credit: 216248.75 }),
    receipt(7, '820:5', { debit: 20448.75 }, discount),
    receipt(8, '821', { credit: 100 }),
  ];

  it('nets the bill, its discount and its corrections where the bill stood', () => {
    const rows = finalReceipts(lines, opening, '310101');
    expect(seen(rows)).toEqual([
      ['R-820', '0.00', '3298040.00', '-3299040.00'],
      [null, '500.00', '0.00', '-3298540.00'],
      ['R-821', '0.00', '100.00', '-3298640.00'],
    ]);
    expect(rows[0]).toMatchObject({
      lineId: 1,
      sourceDocId: '820',
      lineDescription: null,
      counters: ['D:150101'],
      discounted: true,
    });
    expect(rows[2]?.discounted).toBeUndefined();
  });

  it('ends on the balance of the lines it was given', () => {
    const total = lines.reduce((sum, row) => sum.plus(row.debit).minus(row.credit), opening);
    expect(finalReceipts(lines, opening).at(-1)?.balanceAfter.toFixed(2)).toBe(total.toFixed(2));
  });

  it("names a correction of an earlier period's receipt by the receipt's own number", () => {
    const rows = finalReceipts(
      [receipt(1, '7:2', { debit: 30 }), receipt(2, '7:e3', { credit: 10 })],
      opening,
    );
    expect(seen(rows)).toEqual([['R-7', '20.00', '0.00', '-980.00']]);
    expect(rows[0]).toMatchObject({ sourceDocType: 'RECEIPT_RECOST', sourceDocId: '7' });
  });

  it('drops a receipt corrected to nothing and keeps one its discounts took to zero', () => {
    const rows = finalReceipts(
      [
        receipt(1, '7', { credit: 30 }),
        receipt(2, '7:2', { debit: 30 }),
        receipt(3, '8', { credit: 40 }),
        receipt(4, '8', { debit: 40 }, discount),
      ],
      opening,
    );
    expect(seen(rows)).toEqual([['R-8', '0.00', '0.00', '-1000.00']]);
  });

  it('keeps the parties of one receipt apart', () => {
    const rows = finalReceipts(
      [
        receipt(1, '7', { credit: 30 }),
        receipt(2, '7:2', { debit: 30 }),
        receipt(3, '7:2', { credit: 30 }, { partyId: '6' }),
      ],
      opening,
    );
    expect(rows.map((row) => row.partyId)).toEqual(['6']);
  });
});
