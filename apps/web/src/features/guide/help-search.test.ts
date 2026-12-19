import { describe, it, expect } from 'vitest';
import { searchGuide } from './help-search';
import { isGuideQuestion } from './is-guide-question';

describe('Bto help', () => {
  it('finds the actual step for publishing a markdown and creating a return', () => {
    expect(searchGuide('Хугацаатай барааг яаж хямдруулах вэ?')[0]?.passage).toContain(
      '«Хямдрал нийтлэх»',
    );
    expect(searchGuide('Нийлүүлэгчид бараа яаж буцаах вэ?')[0]?.passage).toContain(
      '«Буцаалт үүсгэх»',
    );
  });
  it.each([
    ['Орлого яаж бүртгэх вэ?', 'receipt-create'],
    ['orlogo yaj avah ve', 'receipt-create'],
    ['Баталсан орлогыг яаж засах вэ?', 'orlogo-zasah'],
    ['orlogo yaj zasah ve', 'orlogo-zasah'],
    ['Үлдэгдэл яагаад хасагдсаныг хаанаас харах вэ?', 'movement-history'],
    ['Нийлүүлэгчид бараа яаж буцаах вэ?', 'niiluulegchiin-butsaalt'],
    ['Үнийн тохиргоо хаана байна?', 'supplier-location-prices'],
    ['Хугацаатай барааг яаж хямдруулах вэ?', 'expiry-markdown'],
    ['Тооллого яаж хийх вэ?', 'toollogo'],
    ['Ашгийн самбар хаана байна?', 'profit-board'],
  ])('%s → %s', (q, slug) => {
    expect(isGuideQuestion(q)).toBe(true);
    expect(searchGuide(q)[0]?.article.slug).toBe(slug);
  });
  it('uses the current page for context without mistaking reports for instructions', () => {
    expect(searchGuide('', '/inventory/movements')[0]?.article.slug).toBe('movement-history');
    expect(searchGuide('xgvyuhzx')).toHaveLength(0);
    expect(isGuideQuestion('Өнөөдрийн борлуулалт хэд вэ?')).toBe(false);
  });
});
