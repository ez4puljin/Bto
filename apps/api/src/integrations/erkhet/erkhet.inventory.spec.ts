import { readInventoryPage, readQuantity } from './erkhet.inventory';

const page = (items: unknown[]): string =>
  `<html><script>var items = ${JSON.stringify(items)};</script></html>`;

describe("Erkhet's inventory list", () => {
  it('reads a line with its warehouse, item, count and amounts', () => {
    const [line] = readInventoryPage(
      page([
        {
          record_id: 50589375,
          tr__id: 13123586,
          date: '2026-10-01',
          kind: -29,
          full_code: '510101',
          inv_location__name: 'Заалны архи',
          inventory__code: '923050',
          inventory__name: 'Тамхи',
          count: 10.0,
          unit_price: 4090.909090909091,
          debit_text: '',
          credit_text: '40,909.09',
          discount: '4,500.00',
          total_with_vat: '45,000.00',
          customer__name: 'Харилцагч',
          description: 'Pos Заалны архи',
          bill_number: '120261001_0012',
          rel_accounts: 'кт:311004, дт:120104',
          tr__user: 'user@example.invalid',
        },
      ]),
    );
    expect(line).toMatchObject({
      recordId: 50589375,
      trId: 13123586,
      kind: -29,
      location: 'Заалны архи',
      itemCode: '923050',
      count: '10.0000',
      unitPrice: '4090.9091',
      debit: '0.00',
      credit: '40909.09',
      discount: '4500.00',
      totalWithVat: '45000.00',
    });
  });

  it('reads an empty page past the end and refuses a page without the list', () => {
    expect(readInventoryPage(page([]))).toEqual([]);
    expect(() => readInventoryPage('<html></html>')).toThrow('no `var items`');
    expect(() => readInventoryPage(page([{ record_id: 1, tr__id: 2, kind: -4 }]))).toThrow(
      'no date',
    );
  });

  it('rounds counts and prices to four places', () => {
    expect(readQuantity('0.00005')).toBe('0.0001');
    expect(readQuantity('-2.5')).toBe('-2.5000');
    expect(readQuantity('')).toBe('0.0000');
    expect(readQuantity('1e-05')).toBe('0.0000');
    expect(readQuantity('1.5E+2')).toBe('150.0000');
    expect(readQuantity('12345678901234.5')).toBe('12345678901234.5000');
    expect(() => readQuantity('abc')).toThrow();
  });
});
