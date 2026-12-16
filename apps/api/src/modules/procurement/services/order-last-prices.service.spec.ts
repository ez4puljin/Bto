import { Decimal } from '@tugeel/shared/money';
import type { ErkhetLastReceiptPricesService } from '../../erkhet';
import type { ReceiptsService } from '../../inventory';
import { OrderLastPricesService } from './order-last-prices.service';

const bto = (productId: number, date: string, basePrice: string) => ({
  productId,
  receiptId: 1,
  receiptNumber: 'ОР-1',
  date,
  supplierName: '',
  unitName: 'ш',
  unitPrice: new Decimal(basePrice),
  basePrice: new Decimal(basePrice),
});
const erkhet = (productId: number, date: string, basePrice: string) => ({
  productId,
  erkhetCode: 'X',
  docNumber: '1',
  date,
  partnerName: null,
  locationName: null,
  basePrice: new Decimal(basePrice),
});

describe('OrderLastPricesService (ADR-0365)', () => {
  const service = new OrderLastPricesService(
    {
      lastPrices: jest.fn(() =>
        Promise.resolve([
          bto(1, '2026-12-10', '100'),
          bto(2, '2026-11-01', '200'),
          bto(3, '2026-11-28', '300'),
        ]),
      ),
    } as unknown as ReceiptsService,
    {
      of: jest.fn(() =>
        Promise.resolve([
          erkhet(2, '2026-11-28', '210.12345'),
          erkhet(3, '2026-11-28', '310'),
          erkhet(4, '2026-10-01', '400'),
        ]),
      ),
    } as unknown as ErkhetLastReceiptPricesService,
  );

  it('takes the newer by date, Bto on the same day, either alone', async () => {
    const prices = await service.of([1, 2, 3, 4, 5]);
    expect(prices.get(1)).toMatchObject({ source: 'BTO', date: '2026-12-10' });
    expect(prices.get(2)).toMatchObject({ source: 'ERKHET', date: '2026-11-28' });
    expect(prices.get(2)?.basePrice.toFixed()).toBe('210.12');
    expect(prices.get(3)).toMatchObject({ source: 'BTO' });
    expect(prices.get(4)).toMatchObject({ source: 'ERKHET' });
    expect(prices.has(5)).toBe(false);
  });

  it('asks nothing for no products', async () => {
    expect((await service.of([])).size).toBe(0);
  });
});
