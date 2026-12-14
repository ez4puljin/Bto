import { PosHandinLabelsService } from './pos-handin-labels.service';
import { handinText, oldHandinTill } from './pos-shifts.service';
import type { PosTillsService } from './pos-tills.service';

const tills = (rows: { name: string; warehouseName: string | null }[]) =>
  ({ list: () => Promise.resolve(rows) }) as unknown as PosTillsService;

describe('till hand-in text (owner 2026-12-14)', () => {
  it('names the till, its hall once, and the cashier, without the day', () => {
    expect(handinText('Үндсэн заал', 'Пос1 - Үндсэн заал', 'Баянмөнх')).toBe(
      'Пос1 - Үндсэн заал - Баянмөнх тушаасан бэлэн мөнгө',
    );
    expect(handinText('Үндсэн заал', 'Пос1', 'Баянмөнх')).toBe(
      'Үндсэн заал - Пос1 - Баянмөнх тушаасан бэлэн мөнгө',
    );
    expect(handinText(null, 'Пос1', null)).toBe('Пос1 бэлэн мөнгө');
  });

  it('reads the till out of the old text only', () => {
    expect(oldHandinTill('2026-12-08 Пос1 - Үндсэн заал - тушаасан бэлэн мөнгө')).toBe(
      'Пос1 - Үндсэн заал',
    );
    expect(oldHandinTill('Үндсэн заал - Пос1 бэлэн мөнгө')).toBeNull();
    expect(oldHandinTill('Жанст Ундрам')).toBeNull();
  });

  it('labels old texts by the till, its hall and the cashier; a shared name stays', async () => {
    const service = new PosHandinLabelsService(
      tills([
        { name: 'Пос1 - Үндсэн заал', warehouseName: 'Үндсэн заал' },
        { name: 'Пос2 - Заалны архи', warehouseName: 'Заалны архи' },
        { name: 'Пос3', warehouseName: 'А' },
        { name: 'Пос3', warehouseName: 'Б' },
      ]),
    );
    const labels = await service.labels([
      { memo: '2026-12-08 Пос1 - Үндсэн заал - тушаасан бэлэн мөнгө', counterparty: 'Алтанхуяг' },
      { memo: 'Заалны архи - Пос2 - Заалны архи бэлэн мөнгө', counterparty: 'Сараа' },
      { memo: '2026-12-09 Пос3 - тушаасан бэлэн мөнгө', counterparty: null },
      { memo: 'Бэлэн', counterparty: null },
    ]);
    expect(labels).toEqual([
      'Пос1 - Үндсэн заал - Алтанхуяг тушаасан бэлэн мөнгө',
      'Пос2 - Заалны архи - Сараа тушаасан бэлэн мөнгө',
      null,
      null,
    ]);
  });
});
