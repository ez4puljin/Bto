import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cents, fromCents, moveTarget, nameKey, planDay, summarize } from './plan.mjs';

const line = (over) => ({
  recordId: 1,
  trId: 10,
  date: '2026-10-01',
  kind: -29,
  accountCode: '510101',
  location: 'Заал',
  itemCode: '1001',
  itemName: 'Талх',
  count: '2.0000',
  unitPrice: '1000.0000',
  debit: '0.00',
  credit: '2000.00',
  discount: '0.00',
  totalWithVat: '2200.00',
  party: 'Бүртгэх шаардлагагүй харилцагчид',
  description: 'Pos Бүтэн Оргил',
  billNumber: 'B1',
  relAccounts: 'кт:311004, дт:120105',
  user: 'u',
  ...over,
});

test('names and move targets compare loosely', () => {
  assert.equal(nameKey('03 - Заал'), 'заал');
  assert.equal(nameKey('«Титаник»  ХХК'), 'титаник ххк');
  assert.equal(moveTarget('Заал-1 у/тос,компот'), 'заал');
  assert.equal(moveTarget('Заал-5 Архи,Пиво'), 'заал');
});

test('a day splits into receipts, moves, till and wholesale sales; Kharkhorin is left out', () => {
  const { docs, skipped } = planDay([
    line({ recordId: 1 }),
    line({ recordId: 2, itemCode: '1002' }),
    line({ recordId: 3, trId: 11, description: 'Үндсэн Борлуулалт', party: 'Дэлгүүр ХХК' }),
    line({
      recordId: 4,
      trId: 12,
      kind: -4,
      accountCode: '150101',
      debit: '5000.00',
      credit: '0.00',
      location: 'Бөөний агуулах',
      party: 'Титаник ХХК',
    }),
    line({
      recordId: 5,
      trId: 13,
      kind: -5,
      accountCode: '150101',
      location: 'Бөөний агуулах',
      party: 'Заал-1 у/тос',
    }),
    line({ recordId: 6, trId: 14, location: 'Хархорин заал' }),
    line({ recordId: 7, trId: 15, kind: -26 }),
    line({ recordId: 8, trId: 16, kind: -29, accountCode: '610101' }),
  ]);
  assert.deepEqual(
    docs.map((doc) => [doc.type, doc.trId, doc.lines.length]),
    [
      ['POS_SALE', 10, 2],
      ['WHOLESALE', 11, 1],
      ['RECEIPT', 12, 1],
      ['MOVE', 13, 1],
    ],
  );
  assert.deepEqual(skipped, { kharkhorin: 1, return: 1, 'other -29 610101': 1 });
  const summary = summarize(docs);
  assert.equal(summary.find((row) => row.type === 'POS_SALE').amount, '4000.00');
  assert.equal(summary.find((row) => row.type === 'RECEIPT').amount, '5000.00');
});

test('cents round-trip', () => {
  assert.equal(cents('1234.5'), 123450n);
  assert.equal(fromCents(-5n), '-0.05');
  assert.equal(fromCents(cents('40909.09')), '40909.09');
});
