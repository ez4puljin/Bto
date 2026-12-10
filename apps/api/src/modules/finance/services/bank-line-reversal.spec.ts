import { reversalDayOfLine } from './bank-line-reversal';

describe('the day a bank line is taken back on (ADR-0322)', () => {
  it('is today while the books have no opening', () => {
    expect(reversalDayOfLine('2026-12-04', null)).toBeUndefined();
  });

  it('is the line’s own day up to the opening’s day', () => {
    expect(reversalDayOfLine('2026-12-04', '2026-12-06')).toBe('2026-12-04');
    expect(reversalDayOfLine('2026-12-06', '2026-12-06')).toBe('2026-12-06');
  });

  it('is today for a line after the opening', () => {
    expect(reversalDayOfLine('2026-12-07', '2026-12-06')).toBeUndefined();
  });
});
