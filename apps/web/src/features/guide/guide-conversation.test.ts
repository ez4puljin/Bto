import mn from '@tugeel/shared/i18n/mn.json';
import { describe, expect, it } from 'vitest';
import { manualTurn } from './guide-conversation';
import { isGuideQuestion } from './is-guide-question';
const t = mn.guideHelp;
describe('manual conversation', () => {
  it.each([
    'жолоочийн хорогдолыг яаж гаргах вж',
    'жолоочийн хорогдлыг яаж гаргах вэ',
    'joloochiin horogdol yaj gargah ve',
  ])('%s asks who pays', (q) => {
    expect(isGuideQuestion(q)).toBe(true);
    const first = manualTurn(q);
    expect(first.reply).toBe(t.questionLoss);
    expect(first.hit).toBeUndefined();
    for (const a of ['жолоочоор', 'joloochoor', t.driver])
      expect(manualTurn(a, first).reply).toContain(t.charge);
    for (const a of ['жолоочоор төлүүлэхгүй', t.company])
      expect(manualTurn(a, first).reply).toContain(t.writeOff);
    expect(manualTurn('тийм', first).pending).toBe('loss');
    const payroll = manualTurn(t.payrollChoice, first);
    expect(payroll.pending).toBe('payroll');
    expect(manualTurn(t.countYes, payroll).hit?.article.slug).toBe('toollogo');
    expect(manualTurn('орлого яаж авах вэ', first).hit?.article.slug).toBe('receipt-create');
  });
  it('clarifies the kind of return and remembers the answer', () => {
    const first = manualTurn('Буцаалт яаж хийх вэ?');
    expect(first.pending).toBe('returns');
    const supplier = manualTurn('Нийлүүлэгчид', first);
    expect(supplier.hit?.article.slug).toBe('niiluulegchiin-butsaalt');
    expect(manualTurn('яаж хэвлэх вэ', supplier).hit?.passage).toContain('## Хэвлэх');
    expect(manualTurn(t.shopReturn, first).hit?.article.slug).toBe('office-returns');
    expect(manualTurn(t.wholesaleReturn, first).hit?.article.slug).toBe('customer-returns');
  });
  it.each(['юу яаж гаргах вэ', 'xgvz яаж гаргах вж', 'бараа'])('does not guess for %s', (q) => {
    expect(manualTurn(q).reply).toBe(t.clarify);
  });
  it('uses short answers to clarify receipt actions and does not override topic changes', () => {
    const first = manualTurn('орлого');
    expect(first.pending).toBe('receipt');
    expect(manualTurn('шинээр', first).hit?.article.slug).toBe('receipt-create');
    expect(manualTurn('засах', first).hit?.article.slug).toBe('orlogo-zasah');
    expect(manualTurn('устгах', first).hit?.article.slug).toBe('receipt-cancel');
    expect(manualTurn('тооллого яаж хийх вэ', first).hit?.article.slug).toBe('toollogo');
  });
  it('keeps the right context for short answers, without assuming a payer', () => {
    const first = manualTurn(t.guideQuestion);
    expect(manualTurn('1', first).reply).toContain(t.charge);
    expect(manualTurn('2', first).reply).toContain(t.writeOff);
    expect(manualTurn('жолоочоор төлүүлэх үү байгууллага төлөх үү', first).pending).toBe('loss');
    const receipt = manualTurn('орлого яаж авах вэ');
    expect(manualTurn('тэгээд яаж устгах вэ', receipt).hit?.article.slug).toBe('receipt-cancel');
  });
  it('understands greetings', () => expect(manualTurn('Сайн байна уу').reply).toBe(t.greet));
});
