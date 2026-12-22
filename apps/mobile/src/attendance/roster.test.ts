import { describe, expect, it } from 'vitest';
import type { RosterCell } from '../api/roster';
import { faceOf, shownMonths, swappable } from './roster';

const cell = (date: string, values: Partial<RosterCell> = {}): RosterCell => ({
  date,
  source: 'ROSTER',
  works: true,
  start: '09:00',
  end: '16:00',
  breakMinutes: 0,
  minutes: 420,
  status: null,
  lateMinutes: 0,
  ...values,
});
const OFF = { works: false, start: null, end: null, minutes: 0 };
const NOBODY = { source: 'COMPANY' as const };

describe('«Миний ээлж» (ADR-0391)', () => {
  it('says a day by its hours, a day off, or that nobody gave a shift', () => {
    expect(faceOf(cell('2026-12-26'))).toEqual({ kind: 'SHIFT', start: '09:00', end: '16:00' });
    expect(faceOf(cell('2026-12-26', OFF))).toEqual({ kind: 'OFF' });
    expect(faceOf(cell('2026-12-26', { start: null, end: null }))).toEqual({ kind: 'FLEXIBLE' });
    expect(faceOf(cell('2026-12-26', NOBODY))).toEqual({ kind: 'NONE' });
  });

  it('shows the days to the last typed one, by month, and nothing when none is typed', () => {
    const days = [
      cell('2026-12-30'),
      cell('2026-12-31', OFF),
      cell('2027-01-01', NOBODY),
      cell('2027-01-02', NOBODY),
      cell('2027-01-03', NOBODY),
      cell('2027-01-04', NOBODY),
      cell('2027-01-05', NOBODY),
      cell('2027-01-06', NOBODY),
    ];
    expect(shownMonths(days).map(({ month, days: list }) => [month, list.length])).toEqual([
      ['2026-12', 2],
      ['2027-01', 5],
    ]);
    expect(shownMonths(days.map((day) => ({ ...day, ...NOBODY })))).toEqual([]);
  });

  it('swaps two different days only', () => {
    const morning = cell('2026-12-26');
    const evening = cell('2026-12-26', { start: '16:00', end: '22:00' });
    const off = cell('2026-12-26', OFF);
    expect(swappable(morning, evening)).toBe(true);
    expect(swappable(morning, off)).toBe(true);
    expect(swappable(morning, morning)).toBe(false);
    expect(swappable(off, off)).toBe(false);
  });
});
