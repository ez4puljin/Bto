import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  checkHeader,
  HEADER,
  isIsoDate,
  normalPrice,
  parseCsv,
  plan,
  readRows,
  refusalReport,
} from './rules.mjs';

const head = HEADER.join(',');
const csvOf = (...lines) => [head, ...lines].join('\r\n') + '\r\n';
const recordsOf = (text) => parseCsv(text).slice(1);

test('parses quoted fields with commas, quotes and line breaks, CRLF and a BOM', () => {
  const records = parseCsv('﻿a,b,c\r\n"x, y","say ""hi""","two\nlines"\n1,,3');
  assert.deepEqual(records, [
    { line: 1, fields: ['a', 'b', 'c'] },
    { line: 2, fields: ['x, y', 'say "hi"', 'two\nlines'] },
    { line: 4, fields: ['1', '', '3'] },
  ]);
  assert.throws(() => parseCsv('a,"open\n'), /never closed/);
});

test('the header must be exact', () => {
  checkHeader(parseCsv(csvOf())[0].fields);
  assert.throws(() => checkHeader(['product_id', 'sku']), /header/);
});

test('prices and dates', () => {
  assert.equal(normalPrice('1850.4754'), '1850.4754');
  assert.equal(normalPrice('1200'), '1200.0000');
  assert.equal(normalPrice('007.5'), '7.5000');
  for (const bad of ['0', '0.0000', '-5', '1.23456', '1e3', 'NaN', '', '1,200', '12345678901'])
    assert.equal(normalPrice(bad), null, bad);
  assert.ok(isIsoDate('2026-02-28'));
  assert.ok(!isIsoDate('2026-02-30'));
  assert.ok(!isIsoDate('2026/02/01'));
  assert.ok(!isIsoDate('26-02-01'));
});

test('rows: their own refusals, a product twice refused on every row', () => {
  const { rows, refused } = readRows(
    recordsOf(
      csvOf(
        '11,1001,A1,1850.4754,2026-11-02,ББ-1,P1,"Нийлүүлэгч, ХХК",L1,Агуулах,barcode',
        '12,1002,A2,0,2026-11-02,ББ-2,,,,,code',
        '13,1003,A3,10,2026-13-01,ББ-3,,,,,code',
        '14,1004,,10,2026-01-01,ББ-4,,,,,code',
        '15,1005,A5,10,2026-01-01,,,,,,code',
        '16,1006,A6,10,2026-01-01,ББ-6,,,,,code',
        '16,1006,A6,11,2026-02-01,ББ-7,,,,,code',
        'x,1,A,1,2026-01-01,D,,,,,code',
        '17,1007,A7',
      ),
    ),
  );
  assert.deepEqual(rows, [
    {
      line: 2,
      productId: '11',
      sku: '1001',
      erkhetCode: 'A1',
      unitPrice: '1850.4754',
      receiptDate: '2026-11-02',
      docNumber: 'ББ-1',
      partnerCode: 'P1',
      partnerName: 'Нийлүүлэгч, ХХК',
      locationCode: 'L1',
      locationName: 'Агуулах',
      method: 'barcode',
    },
  ]);
  assert.deepEqual(
    refused.map((item) => [item.line, item.reason]),
    [
      [3, 'PRICE'],
      [4, 'DATE'],
      [5, 'CODE_MISSING'],
      [6, 'DOC_MISSING'],
      [9, 'PRODUCT_ID'],
      [10, 'COLUMNS'],
      [7, 'DUPLICATE_PRODUCT'],
      [8, 'DUPLICATE_PRODUCT'],
    ],
  );
});

test('the plan against the database: insert, update, unchanged and the product checks', () => {
  const { rows } = readRows(
    recordsOf(
      csvOf(
        '1,101,C1,100,2026-01-01,D1,,,,,code',
        '2,102,C2,200,2026-01-01,D2,,,,,code',
        '3,103,C3,300,2026-01-01,D3,,,,,code',
        '4,104,C4,400,2026-01-01,D4,,,,,code',
        '5,999,C5,500,2026-01-01,D5,,,,,code',
        '6,106,C6,600,2026-01-01,D6,,,,,code',
        '7,107,C7,700,2026-01-01,D7,,,,,code',
      ),
    ),
  );
  const products = new Map([
    ['1', { sku: '101', status: 'ACTIVE' }],
    ['2', { sku: '102', status: 'ACTIVE' }],
    ['3', { sku: '103', status: 'ACTIVE' }],
    ['5', { sku: '105', status: 'ACTIVE' }],
    ['6', { sku: '106', status: 'INACTIVE' }],
    ['7', { sku: '107', status: 'ACTIVE' }],
  ]);
  const same = {
    erkhetCode: 'C2',
    unitPrice: '200.0000',
    receiptDate: '2026-01-01',
    docNumber: 'D2',
    partnerCode: null,
    partnerName: null,
    locationCode: null,
    locationName: null,
  };
  const stored = new Map([
    ['2', same],
    ['3', { ...same, erkhetCode: 'C3', docNumber: 'D3', unitPrice: '299.0000' }],
  ]);
  const out = plan(rows, products, stored);
  assert.deepEqual(
    out.insert.map((row) => row.productId),
    ['1', '7'],
  );
  assert.deepEqual(
    out.update.map((row) => row.productId),
    ['3'],
  );
  assert.deepEqual(
    out.unchanged.map((row) => row.productId),
    ['2'],
  );
  assert.deepEqual(
    out.refused.map((item) => [item.productId, item.reason]),
    [
      ['4', 'PRODUCT_NOT_FOUND'],
      ['5', 'SKU_MISMATCH'],
      ['6', 'PRODUCT_NOT_ACTIVE'],
    ],
  );
  const report = refusalReport(
    Array.from({ length: 25 }, (_, i) => ({ line: i + 2, productId: '1', reason: 'PRICE' })),
  );
  assert.equal(report[0].count, 25);
  assert.equal(report[0].first.length, 20);
});
