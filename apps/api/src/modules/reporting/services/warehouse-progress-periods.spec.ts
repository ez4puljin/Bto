import { progressComparison, progressDays } from './warehouse-progress-periods';

const SINCE = '2026-12-07';

describe('progressDays', () => {
  it('covers today, seven days, the month so far and the month before', () => {
    expect(progressDays('TODAY', '2026-12-28')).toEqual({ from: '2026-12-28', to: '2026-12-28' });
    expect(progressDays('WEEK', '2026-12-28')).toEqual({ from: '2026-12-22', to: '2026-12-28' });
    expect(progressDays('MONTH', '2026-12-28')).toEqual({ from: '2026-12-01', to: '2026-12-28' });
    expect(progressDays('LAST_MONTH', '2027-01-05')).toEqual({
      from: '2026-12-01',
      to: '2026-12-31',
    });
  });
});

describe('progressComparison', () => {
  it('puts a day and a week against the same weekdays a week earlier, up to the same hour', () => {
    expect(progressComparison('TODAY', '2026-12-28', SINCE)).toEqual({
      current: { from: '2026-12-28', to: '2026-12-28' },
      previous: { from: '2026-12-21', to: '2026-12-21' },
      sameHour: true,
    });
    expect(progressComparison('WEEK', '2026-12-28', SINCE)).toEqual({
      current: { from: '2026-12-22', to: '2026-12-28' },
      previous: { from: '2026-12-15', to: '2026-12-21' },
      sameHour: true,
    });
  });

  it('puts a running month against the same days, an ended one against the whole month before', () => {
    expect(progressComparison('MONTH', '2027-02-14', SINCE)).toEqual({
      current: { from: '2027-02-01', to: '2027-02-14' },
      previous: { from: '2027-01-01', to: '2027-01-14' },
      sameHour: true,
    });
    expect(progressComparison('LAST_MONTH', '2027-03-14', SINCE)).toEqual({
      current: { from: '2027-02-01', to: '2027-02-28' },
      previous: { from: '2027-01-01', to: '2027-01-31' },
      sameHour: false,
    });
    // The 31st has no counterpart in a shorter month: that month whole, to its last hour.
    expect(progressComparison('MONTH', '2027-03-31', SINCE)).toMatchObject({
      previous: { from: '2027-02-01', to: '2027-02-28' },
      sameHour: false,
    });
  });

  it('leaves out the first days Bto has no sales of on both sides', () => {
    expect(progressComparison('MONTH', '2027-01-10', SINCE)).toEqual({
      current: { from: '2027-01-07', to: '2027-01-10' },
      previous: { from: '2026-12-07', to: '2026-12-10' },
      sameHour: true,
    });
  });

  it('compares with nothing when the earlier period is before the first sale', () => {
    expect(progressComparison('MONTH', '2026-12-28', SINCE)).toBeNull();
    expect(progressComparison('MONTH', '2027-01-05', SINCE)).toBeNull();
    expect(progressComparison('LAST_MONTH', '2027-01-05', SINCE)).toBeNull();
    expect(progressComparison('WEEK', '2026-12-28', null)).toBeNull();
  });
});
