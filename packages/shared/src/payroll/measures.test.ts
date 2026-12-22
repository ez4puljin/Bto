import { describe, expect, it } from 'vitest';
import { Decimal } from '../money';
import {
  amountCut,
  averageKnown,
  kpiMonthScore,
  kpiPersonScore,
  planFulfilment,
  planMet,
  planTarget,
  projectedSales,
  raceResults,
  sharePercent,
  suggestedPlan,
  unitCuts,
  weeklyChecks,
} from './index';

const text = (value: { toFixed(places: number): string } | null) =>
  value === null ? null : value.toFixed(2);
/** `count` days from the 1st of June 2026 (a Monday), each with the net of its place in the week. */
const past = (count: number, net: (weekday: number) => number) =>
  Array.from({ length: count }, (_, index) => ({
    day: `2026-06-${String(index + 1).padStart(2, '0')}`,
    net: net(index % 7),
  }));

describe('a sales plan', () => {
  it('counts what was sold in percent, rounded down', () => {
    expect(text(planFulfilment('500000', '1000000'))).toBe('50.00');
    expect(text(planFulfilment('999999.99', '1000000'))).toBe('99.99');
    expect(text(planFulfilment('1200000', '1000000'))).toBe('120.00');
    expect(text(planFulfilment('-5', '1000000'))).toBe('0.00');
    expect(text(planFulfilment('5', '0'))).toBe('0.00');
  });

  it('asks for the whole plan unless the position asks for a part of it', () => {
    expect(text(planTarget('1000000', '0'))).toBe('1000000.00');
    expect(text(planTarget('1000000', '100'))).toBe('1000000.00');
    expect(text(planTarget('1000000', '90'))).toBe('900000.00');
  });

  it('is met or missed, and unknown while its days run', () => {
    const plan = { plan: '1000000', thresholdPercent: '0', to: '2026-12-31' };
    expect(planMet({ ...plan, actual: '1000000', today: '2026-12-20' })).toBe(true);
    expect(planMet({ ...plan, actual: '999999.99', today: '2026-12-31' })).toBeNull();
    expect(planMet({ ...plan, actual: '999999.99', today: '2027-01-01' })).toBe(false);
    expect(
      planMet({ ...plan, thresholdPercent: '90', actual: '900000', today: '2027-01-01' }),
    ).toBe(true);
  });
});

describe('one person’s score of a measured item', () => {
  const december = { fullDays: 22, monthDays: 31 };

  it('keeps the days earned whole when the rest is missed', () => {
    expect(text(kpiPersonScore('0', december, null))).toBe('70.97');
    expect(text(kpiPersonScore('100', december, null))).toBe('100.00');
  });

  it('pays the planned days of someone who came or left inside the month', () => {
    const whole = { fullDays: 0, monthDays: 30 };
    expect(text(kpiPersonScore('100', whole, { days: 13, monthDays: 26 }))).toBe('50.00');
    expect(text(kpiPersonScore('100', whole, { days: 26, monthDays: 26 }))).toBe('100.00');
    expect(text(kpiPersonScore('0', whole, { days: 13, monthDays: 26 }))).toBe('0.00');
  });

  it('lets a race pay more than its own amount', () => {
    expect(text(kpiPersonScore('200', { fullDays: 0, monthDays: 30 }, null, 999.99))).toBe(
      '200.00',
    );
    expect(text(kpiPersonScore('200', { fullDays: 0, monthDays: 30 }, null))).toBe('100.00');
  });
});

describe('the race', () => {
  const show = (rows: ReturnType<typeof raceResults>) =>
    rows.map((row) => [row.userId, row.rank, row.prize.toFixed(2)]);

  it('gives the prizes in the order of the sales', () => {
    expect(
      show(
        raceResults(
          [
            { userId: 1, sales: '10' },
            { userId: 2, sales: '30' },
            { userId: 3, sales: '20' },
          ],
          ['300', '100'],
        ),
      ),
    ).toEqual([
      [2, 1, '300.00'],
      [3, 2, '100.00'],
      [1, 3, '0.00'],
    ]);
  });

  it('shares the prizes of equal places, and pays nothing for no sales', () => {
    expect(
      show(
        raceResults(
          [
            { userId: 1, sales: '20' },
            { userId: 2, sales: '20' },
            { userId: 3, sales: '0' },
          ],
          ['300', '100', '50'],
        ),
      ),
    ).toEqual([
      [1, 1, '200.00'],
      [2, 1, '200.00'],
      [3, 3, '0.00'],
    ]);
  });

  it('is empty without racers', () => {
    expect(raceResults([], ['300'])).toEqual([]);
  });
});

describe('the suggested plan', () => {
  it('sells each coming day like the same weekday before, in whole tugrik', () => {
    const days = past(14, (weekday) => (weekday === 5 ? 200_000 : 100_000));
    // Monday 15 June to Sunday 21 June: six ordinary days and a Saturday.
    expect(text(projectedSales(days, '2026-06-15', '2026-06-21'))).toBe('800000.00');
    expect(text(projectedSales(days, '2026-06-20', '2026-06-20'))).toBe('200000.00');
    expect(
      text(
        projectedSales(
          past(7, () => 100.4),
          '2026-06-15',
          '2026-06-15',
        ),
      ),
    ).toBe('100.00');
  });

  it('is rounded to whole hundred thousands', () => {
    const days = past(14, () => 123_456);
    expect(text(suggestedPlan(days, '2026-06-15', '2026-06-21'))).toBe('900000.00');
  });

  it('says nothing from less than a week, no sales, or no days', () => {
    expect(
      suggestedPlan(
        past(6, () => 1_000_000),
        '2026-06-15',
        '2026-06-21',
      ),
    ).toBeNull();
    expect(
      suggestedPlan(
        past(14, () => 0),
        '2026-06-15',
        '2026-06-21',
      ),
    ).toBeNull();
    expect(
      projectedSales(
        past(14, () => 1),
        '2026-06-22',
        '2026-06-21',
      ),
    ).toBeNull();
  });
});

describe('scores read from the records', () => {
  it('counts a share in percent, whole when there was nothing to do', () => {
    expect(text(sharePercent(2, 3))).toBe('66.67');
    expect(text(sharePercent(0, 4))).toBe('0.00');
    expect(text(sharePercent(0, 0))).toBe('100.00');
  });

  it('averages only what is known', () => {
    expect(averageKnown([])).toBeNull();
    expect(averageKnown([null, null])).toBeNull();
    expect(text(averageKnown([new Decimal(100), null, new Decimal(0), new Decimal(0)]))).toBe(
      '33.33',
    );
  });

  it('takes a fixed amount off for each thing found, never more than the counted days are worth', () => {
    const span = { fullDays: 22, monthDays: 31 };
    const cut = (count: number, each = '10000') =>
      unitCuts({ amount: '100000', each, count, span });
    const paid = (count: number, each?: string) =>
      new Decimal('100000')
        .times(kpiMonthScore(cut(count, each).percent, span))
        .div(100)
        .toFixed(0);
    expect(cut(0)).toMatchObject({ total: new Decimal(0) });
    expect(paid(0)).toBe('100000');
    expect(text(cut(2).total)).toBe('20000.00');
    // The month's score keeps two decimals: 80.00 %.
    expect(paid(2)).toBe('80000');
    // Nine counted days of 31 are worth 29,032.26: that is all the month can lose.
    expect(text(cut(3).total)).toBe('29032.26');
    expect(cut(3).percent.isZero()).toBe(true);
    expect(paid(9)).toBe('70970');
  });

  it('takes nothing off a month earned whole before the KPIs began', () => {
    const whole = unitCuts({
      amount: '100000',
      each: '10000',
      count: 5,
      span: { fullDays: 31, monthDays: 31 },
    });
    expect(text(whole.total)).toBe('0.00');
    expect(text(whole.percent)).toBe('100.00');
  });

  it('takes the typed amounts of the floor organiser off, down to what is counted (ADR-0395)', () => {
    const span = { fullDays: 0, monthDays: 30 };
    const cut = (sum: string) => amountCut({ amount: '100000', cut: sum, span });
    expect(text(cut('12500').percent)).toBe('87.50');
    expect(text(cut('250000').total)).toBe('100000.00');
    expect(cut('250000').percent.isZero()).toBe(true);
  });

  it('asks for four weekly checks a month, a fifth Saturday adds none', () => {
    expect(weeklyChecks(1, 2)).toEqual({ done: 1, due: 2 });
    expect(weeklyChecks(4, 5)).toEqual({ done: 4, due: 4 });
    expect(weeklyChecks(5, 5)).toEqual({ done: 4, due: 4 });
    expect(weeklyChecks(0, 0)).toEqual({ done: 0, due: 0 });
  });
});
