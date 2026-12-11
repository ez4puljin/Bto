import { describe, expect, it } from 'vitest';
import { deliveryParts, deliveryQuantity } from './delivery-lines';

describe('delivery quantity with a known frozen box size', () => {
  it('uses Cyrillic piece/box suffixes while retaining other base-unit names', () => {
    expect(deliveryQuantity('8', 'Ш')).toBe('8Ш');
    expect(deliveryQuantity('8', 'ширхэг')).toBe('8Ш');
    expect(deliveryQuantity('8', 'кг')).toBe('8 кг');
    expect(deliveryQuantity('25', 'кг', '12')).toBe('2Х × 12 кг + 1 кг');
  });
  it.each([
    ['8', '12', '8Ш'],
    ['11', '12', '11Ш'],
    ['12', '12', '1Х × 12Ш'],
    ['24', '12', '2Х × 12Ш'],
    ['25', '12', '2Х × 12Ш + 1Ш'],
    ['240', '12', '20Х × 12Ш'],
    ['25', null, '25Ш'],
    ['0', '12', '0Ш'],
    ['8', '0', '8Ш'],
    ['8', '1', '8Ш'],
    ['8', '2.5', '8Ш'],
  ])('%s base units, box size %s → %s', (qty, box, expected) => {
    expect(deliveryQuantity(qty, 'ш', box)).toBe(expected);
  });

  it('combines an equivalent paid remainder but preserves price changes and free parts', () => {
    const line = {
      qtyBase: '29',
      baseUnitName: 'ш',
      boxFactorSnapshot: '12',
      total: '26100',
      parts: [
        { qty: '2', qtyBase: '24', uomName: 'box', unitPrice: '12000', total: '24000' },
        { qty: '1', qtyBase: '1', uomName: 'ш', unitPrice: '1000', total: '1000' },
        { qty: '1', qtyBase: '1', uomName: 'ш', unitPrice: '1100', total: '1100' },
        { qty: '3', qtyBase: '3', uomName: 'ш', unitPrice: '0', total: '0' },
      ],
    };
    const rows = deliveryParts(line);
    expect(rows.map((part) => [part.qty, part.unitPrice, part.total])).toEqual([
      ['25', '1000.00', '25000.00'],
      ['1', '1100', '1100'],
      ['3', '0', '0'],
    ]);
    expect(line.parts[0]?.qty).toBe('2');
    expect(deliveryParts({ ...line, boxFactorSnapshot: null })).toHaveLength(4);
  });
});
