import { Decimal } from '@tugeel/shared/money';
import { expectedByNow, progressRange, progressState } from './plan-figures';

describe('the progress of a sales plan', () => {
  const plan = { from: '2026-12-23', to: '2026-12-31', amount: new Decimal(900) };
  const state = (actual: number, today: string) => progressState(plan, new Decimal(actual), today);

  it('covers a day, the last seven days, the month so far and the month before', () => {
    expect(progressRange('TODAY', '2027-01-02')).toEqual({ from: '2027-01-02', to: '2027-01-02' });
    expect(progressRange('WEEK', '2027-01-02')).toEqual({ from: '2026-12-27', to: '2027-01-02' });
    expect(progressRange('MONTH', '2027-01-02')).toEqual({ from: '2027-01-01', to: '2027-01-02' });
    expect(progressRange('LAST_MONTH', '2027-01-02')).toEqual({
      from: '2026-12-01',
      to: '2026-12-31',
    });
  });

  it('expects the share of the days already over, never of today', () => {
    expect(expectedByNow(plan, '2026-12-20').toFixed()).toBe('0');
    expect(expectedByNow(plan, '2026-12-23').toFixed()).toBe('0');
    expect(expectedByNow(plan, '2026-12-26').toFixed()).toBe('300');
    expect(expectedByNow(plan, '2027-01-01').toFixed()).toBe('900');
  });

  it('says how the plan stands', () => {
    expect(state(0, '2026-12-22')).toBe('WAITING');
    expect(state(0, '2026-12-23')).toBe('ON_TRACK');
    expect(state(300, '2026-12-26')).toBe('ON_TRACK');
    expect(state(299, '2026-12-26')).toBe('BEHIND');
    expect(state(900, '2026-12-26')).toBe('MET');
    expect(state(899, '2027-01-01')).toBe('MISSED');
  });
});
