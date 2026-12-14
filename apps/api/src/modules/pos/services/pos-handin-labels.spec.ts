import { PosHandinLabelsService } from './pos-handin-labels.service';
import { handinText, oldHandinTill } from './pos-shifts.service';
import type { PosTillsService } from './pos-tills.service';

const tills = (rows: { name: string; warehouseName: string | null }[]) =>
  ({ list: () => Promise.resolve(rows) }) as unknown as PosTillsService;

describe('till hand-in text (owner 2026-12-14)', () => {
  it('names the hall and the till, without the day', () => {
    expect(handinText('Үндсэн заал', 'Пос1')).toBe('Үндсэн заал - Пос1 бэлэн мөнгө');
    expect(handinText(null, 'Пос1')).toBe('Пос1 бэлэн мөнгө');
  });

  it('reads the till out of the old text only', () => {
    expect(oldHandinTill('2026-12-08 Пос1 - тушаасан бэлэн мөнгө')).toBe('Пос1');
    expect(oldHandinTill('2026-12-08 Касс 2 - тушаасан бэлэн мөнгө')).toBe('Касс 2');
    expect(oldHandinTill('Үндсэн заал - Пос1 бэлэн мөнгө')).toBeNull();
    expect(oldHandinTill('Жанст Ундрам')).toBeNull();
  });

  it('labels old texts by the till hall, leaving a shared till name as written', async () => {
    const service = new PosHandinLabelsService(
      tills([
        { name: 'Пос1', warehouseName: 'Үндсэн заал' },
        { name: 'Пос2', warehouseName: 'Заалны архи' },
        { name: 'Пос3', warehouseName: 'А' },
        { name: 'Пос3', warehouseName: 'Б' },
      ]),
    );
    const labels = await service.labels([
      '2026-12-08 Пос1 - тушаасан бэлэн мөнгө',
      '2026-12-09 Пос2 - тушаасан бэлэн мөнгө',
      '2026-12-09 Пос3 - тушаасан бэлэн мөнгө',
      'Бэлэн',
    ]);
    expect([...labels]).toEqual([
      ['2026-12-08 Пос1 - тушаасан бэлэн мөнгө', 'Үндсэн заал - Пос1 бэлэн мөнгө'],
      ['2026-12-09 Пос2 - тушаасан бэлэн мөнгө', 'Заалны архи - Пос2 бэлэн мөнгө'],
    ]);
  });
});
