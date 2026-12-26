import { describe, expect, it } from 'vitest';
import { Decimal } from '../money';
import {
  buildPosapiReceipt,
  EbarimtBuildError,
  type EbarimtLineInput,
  type EbarimtReceiptInput,
  posapiJson,
  refusedBarcodes,
  relaxRefusedBarcodes,
  withoutCardData,
} from './ebarimt';

const line = (over: Partial<EbarimtLineInput> = {}): EbarimtLineInput => ({
  name: 'Кола',
  barCode: '4006381333931',
  barCodeType: 'GS1',
  classificationCode: '1234567',
  taxType: 'VAT_ABLE',
  taxProductCode: null,
  measureUnit: 'ш',
  qty: '2',
  total: '2600.00',
  vat: '236.36',
  cityTax: '0',
  ...over,
});

const receipt = (over: Partial<EbarimtReceiptInput> = {}): EbarimtReceiptInput => ({
  type: 'B2C',
  merchantTin: '20000000002',
  districtCode: '1234',
  branchNo: null,
  posNo: null,
  customerTin: null,
  consumerNo: null,
  inactiveId: null,
  lines: [line()],
  payments: [{ code: 'CASH', amount: '2600' }],
  ...over,
});

const codeOf = (work: () => unknown): string | null => {
  try {
    work();
    return null;
  } catch (error) {
    return error instanceof EbarimtBuildError ? error.code : 'OTHER';
  }
};

describe('the PosAPI 3.0 receipt (ADR-0065)', () => {
  it('builds a citizen’s receipt whose header, sub-receipt and payments agree', () => {
    const built = buildPosapiReceipt(receipt());
    expect(built.type).toBe('B2C_RECEIPT');
    expect(built.totalAmount.toFixed(2)).toBe('2600.00');
    expect(built.totalVAT.toFixed(2)).toBe('236.36');
    expect(built.customerTin).toBeNull();
    expect(built.receipts).toHaveLength(1);
    expect(built.receipts[0]?.items[0]?.unitPrice.toFixed(2)).toBe('1300.00');
    expect(built.payments).toEqual([
      { code: 'CASH', status: 'PAID', paidAmount: new Decimal('2600.00') },
    ]);
    expect(built).not.toHaveProperty('billIdSuffix');
  });

  it('sends the branch and PosAPI numbers, and an empty barcode for a unit without one', () => {
    const built = buildPosapiReceipt(
      receipt({ branchNo: '01', posNo: '00000001', lines: [line({ barCode: null })] }),
    );
    expect(built).toMatchObject({ branchNo: '01', posNo: '00000001' });
    expect(built.receipts[0]?.items[0]).toMatchObject({ barCode: '', barCodeType: 'UNDEFINED' });
  });

  it('splits the tax types into sub-receipts and keeps the exempt line’s product code', () => {
    const built = buildPosapiReceipt(
      receipt({
        lines: [
          line(),
          line({
            name: 'Талх',
            taxType: 'VAT_FREE',
            taxProductCode: '305',
            total: '1000',
            vat: '0',
          }),
        ],
        payments: [
          { code: 'CASH', amount: '600' },
          { code: 'PAYMENT_CARD', amount: '3000' },
        ],
      }),
    );
    expect(built.receipts.map((sub) => [sub.taxType, sub.totalAmount.toFixed(2)])).toEqual([
      ['VAT_ABLE', '2600.00'],
      ['VAT_FREE', '1000.00'],
    ]);
    expect(built.receipts[1]?.items[0]?.taxProductCode).toBe('305');
    expect(built.receipts[0]?.items[0]?.taxProductCode).toBeNull();
    expect(built.totalAmount.toFixed(2)).toBe('3600.00');
  });

  it('makes a company’s receipt with its TIN and replaces an earlier one', () => {
    const built = buildPosapiReceipt(
      receipt({ type: 'B2B', customerTin: '10000000001', consumerNo: '12345678', inactiveId: 'X' }),
    );
    expect(built.type).toBe('B2B_RECEIPT');
    expect(built.customerTin).toBe('10000000001');
    expect(built.receipts[0]?.customerTin).toBe('10000000001');
    expect(built.consumerNo).toBeNull();
    expect(built.inactiveId).toBe('X');
  });

  it('gives a sub-receipt the VAT of its total when the lines’ rounded VATs drift a cent, items unchanged', () => {
    // The real refusal of 2026-12-07: lines summing 18314.54, PosAPI's figure 18314.55.
    const lines = [
      line({ total: '100730.00', vat: '9157.27' }),
      line({ total: '100730.00', vat: '9157.27' }),
    ];
    const built = buildPosapiReceipt(
      receipt({ lines, payments: [{ code: 'CASH', amount: '201460' }] }),
    );
    expect(built.receipts[0]?.totalVAT.toFixed(2)).toBe('18314.55');
    expect(built.totalVAT.toFixed(2)).toBe('18314.55');
    // Each item keeps the VAT of its own total: PosAPI checks the items too.
    expect(built.receipts[0]?.items.map((item) => item.totalVAT.toFixed(2))).toEqual([
      '9157.27',
      '9157.27',
    ]);
    // And one cent too many: 200970 at 10% is 18270.00.
    const over = buildPosapiReceipt(
      receipt({
        lines: [
          line({ total: '100485.00', vat: '9135.01' }),
          line({ total: '100485.00', vat: '9135.00' }),
        ],
        payments: [{ code: 'CASH', amount: '200970' }],
      }),
    );
    expect(over.totalVAT.toFixed(2)).toBe('18270.00');
    // A line's VAT that agrees already is kept as it is.
    expect(buildPosapiReceipt(receipt()).totalVAT.toFixed(2)).toBe('236.36');
  });

  it('refuses what PosAPI would refuse, before sending anything', () => {
    expect(codeOf(() => buildPosapiReceipt(receipt({ lines: [] })))).toBe('NO_LINES');
    expect(codeOf(() => buildPosapiReceipt(receipt({ districtCode: '' })))).toBe(
      'DISTRICT_CODE_INVALID',
    );
    expect(
      codeOf(() => buildPosapiReceipt(receipt({ lines: [line({ classificationCode: '' })] }))),
    ).toBe('CLASSIFICATION_CODE_INVALID');
    expect(
      codeOf(() => buildPosapiReceipt(receipt({ lines: [line({ taxType: 'VAT_ZERO' })] }))),
    ).toBe('TAX_PRODUCT_CODE_MISSING');
    expect(codeOf(() => buildPosapiReceipt(receipt({ type: 'B2B' })))).toBe('CUSTOMER_TIN_INVALID');
    expect(
      codeOf(() => buildPosapiReceipt(receipt({ payments: [{ code: 'CASH', amount: '2599' }] }))),
    ).toBe('PAYMENTS_MISMATCH');
  });

  it('writes money as plain JSON numbers with their own digits', () => {
    const json = posapiJson(buildPosapiReceipt(receipt()));
    expect(json).toContain('"totalAmount":2600');
    expect(json).toContain('"totalVAT":236.36');
    expect(json).toContain('"qty":2');
    expect(json).not.toContain('dec:');
    expect(JSON.parse(json).payments[0].paidAmount).toBe(2600);
  });
});

describe('a barcode PosAPI refuses (2026-12-08)', () => {
  const two = () =>
    buildPosapiReceipt(
      receipt({
        lines: [line({ name: 'Хөц Будаа 1 кг' }), line({ name: 'Кола', barCode: '5449000000996' })],
        payments: [{ code: 'CASH', amount: '5200' }],
      }),
    );
  const refusal = "'Хөц Будаа 1 кг' бүтээгдэхүүний barCode GS1 нөхцөлийг хангасангүй";
  const items = (request: ReturnType<typeof two>) => request.receipts.flatMap((r) => r.items);

  it('sends every GS1 barcode as UNDEFINED, keeping the codes and the amounts', () => {
    const request = two();
    const relaxed = relaxRefusedBarcodes(request, refusal);
    expect(items(relaxed!).map((item) => [item.barCode, item.barCodeType])).toEqual([
      ['4006381333931', 'UNDEFINED'],
      ['5449000000996', 'UNDEFINED'],
    ]);
    expect(relaxed!.totalAmount.toFixed(2)).toBe(request.totalAmount.toFixed(2));
    expect(refusedBarcodes(request, refusal)).toEqual(['4006381333931']);
  });

  it('then empties only the named item’s barcode, and gives up when nothing is left', () => {
    const once = relaxRefusedBarcodes(two(), refusal)!;
    const twice = relaxRefusedBarcodes(once, "'Хөц Будаа 1 кг' бүтээгдэхүүний barCode буруу")!;
    expect(items(twice).map((item) => item.barCode)).toEqual(['', '5449000000996']);
    const thrice = relaxRefusedBarcodes(twice, "'Хөц Будаа 1 кг' бүтээгдэхүүний barCode буруу");
    expect(thrice).toBeNull();
  });

  it('leaves a refusal that is not about a barcode alone', () => {
    expect(relaxRefusedBarcodes(two(), 'totalVAT буруу')).toBeNull();
  });
});

describe('PosAPI invoices and reporting period', () => {
  const id = '123456789012345678901234567890123';
  const buyer = { type: 'B2B' as const, customerTin: '10000000001' };
  it.each([{}, buyer])('issues, replaces and settles a separate invoice %j', (who) => {
    const invoice = receipt({ ...who, documentKind: 'INVOICE', payments: [] });
    expect(buildPosapiReceipt(invoice)).toMatchObject({
      type: invoice.type + '_INVOICE',
      payments: [],
      invoiceId: null,
    });
    expect(buildPosapiReceipt({ ...invoice, inactiveId: id }).inactiveId).toBe(id);
    expect(buildPosapiReceipt(receipt({ ...who, invoiceId: id }))).toMatchObject({
      type: invoice.type + '_RECEIPT',
      invoiceId: id,
    });
  });
  it('cannot turn a paid receipt into an invoice or accept a bogus settlement', () => {
    for (const data of [
      receipt({ documentKind: 'INVOICE' }),
      receipt({ invoiceId: 'bad' }),
      receipt({ documentKind: 'INVOICE', payments: [], invoiceId: id }),
    ]) {
      expect(codeOf(() => buildPosapiReceipt(data))).toBe('INVOICE_INVALID');
    }
    expect(codeOf(() => buildPosapiReceipt(receipt({ invoiceId: id, payments: [] })))).toBe(
      'PAYMENTS_MISMATCH',
    );
  });
  it('uses Ulaanbaatar January at the year boundary and preserves a correction', () => {
    const now = new Date('2026-12-31T16:00:00Z');
    const data = receipt({ ...buyer, reportMonth: '2026-12-01', inactiveId: id });
    expect(codeOf(() => buildPosapiReceipt(data, new Date('2027-01-07T16:00:00Z')))).toBe(
      'REPORT_MONTH_INVALID',
    );
    expect(buildPosapiReceipt(data, new Date('2027-01-07T15:59:59Z')).reportMonth).toBe(
      '2026-12-01',
    );
    expect(
      buildPosapiReceipt({ ...data, reportMonth: undefined }, new Date('2027-02-16T16:00:00Z')),
    ).toMatchObject({ inactiveId: id, reportMonth: null });
    expect(buildPosapiReceipt(data, now)).toMatchObject({
      reportMonth: '2026-12-01',
      inactiveId: id,
    });
    for (const invalid of [
      receipt({ reportMonth: '2026-12-01' }),
      { ...data, reportMonth: '2026-12-02' },
      { ...data, reportMonth: '2027-01-01' },
      { ...data, reportMonth: '2026-11-01' },
    ]) {
      expect(codeOf(() => buildPosapiReceipt(invalid, now))).toBe('REPORT_MONTH_INVALID');
    }
  });
});

it('carries only a verified masked card on an original citizen receipt', () => {
  const data = {
    terminalID: '12345678',
    rrn: '000000123456',
    maskedCardNumber: '123456******0000',
    easy: true as const,
  };
  const payment = { code: 'PAYMENT_CARD' as const, amount: '2600', data };
  const issued = buildPosapiReceipt(receipt({ payments: [payment] }));
  expect(issued.payments[0]?.data).toEqual(data);
  for (const input of [
    receipt({ payments: [{ ...payment, code: 'CASH' }] }),
    receipt({
      payments: [{ ...payment, data: { ...data, maskedCardNumber: '1234567890123456' } }],
    }),
    receipt({ payments: [payment], type: 'B2B', customerTin: '10000000001' }),
    receipt({ payments: [payment], inactiveId: '123456789012345678901234567890123' }),
    receipt({ payments: [{ code: 'PAYMENT_CARD', amount: '2600' }] }),
  ])
    expect(buildPosapiReceipt(input).payments[0]?.data).toBeUndefined();
});

it('drops the card details for the retry of a refused receipt and changes nothing else', () => {
  const data = {
    terminalID: '12345678',
    rrn: '000000123456',
    maskedCardNumber: '123456******0000',
    easy: true as const,
  };
  const payment = { code: 'PAYMENT_CARD' as const, amount: '2600' };
  const plain = buildPosapiReceipt(receipt({ payments: [payment] }));
  const carded = buildPosapiReceipt(receipt({ payments: [{ ...payment, data }] }));
  expect(withoutCardData(carded)).toEqual(plain);
  expect(withoutCardData(plain)).toBeNull();
});
