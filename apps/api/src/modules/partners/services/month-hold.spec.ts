import { monthHoldsDue } from './customer-app-accounts.service';

describe('monthHoldsDue (ADR-0377)', () => {
  it('holds «Мөрөн» from the 21st and «Орон нутаг» from the 1st, a missed run a few days late', () => {
    expect(monthHoldsDue('2026-12-21')).toEqual([{ group: 'DAY_20', period: 'DAY_20:2026-12' }]);
    expect(monthHoldsDue('2026-12-25')).toEqual([{ group: 'DAY_20', period: 'DAY_20:2026-12' }]);
    expect(monthHoldsDue('2027-01-01')).toEqual([
      { group: 'MONTH_END', period: 'MONTH_END:2027-01' },
    ]);
    expect(monthHoldsDue('2027-01-05')).toHaveLength(1);
  });

  it('holds nothing on any other day', () => {
    for (const day of ['2026-12-18', '2026-12-20', '2026-12-26', '2027-01-06', '2027-01-31']) {
      expect(monthHoldsDue(day)).toEqual([]);
    }
  });
});
