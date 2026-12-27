import dayjs from 'dayjs';
import { describe, expect, it } from 'vitest';
import { BUSINESS_TZ, formatUbMinute, formatUbTime } from './dayjs';

describe('formatUbMinute and formatUbTime', () => {
  it('write what dayjs does, midnight and the daylight saving of the past with it', () => {
    const step = (7 * 60 + 13) * 60_000;
    for (let at = Date.UTC(2014, 0, 1); at < Date.UTC(2032, 0, 1); at += step * 17) {
      const iso = new Date(at).toISOString();
      const there = dayjs(iso).tz(BUSINESS_TZ);
      expect(formatUbMinute(iso)).toBe(there.format('YYYY-MM-DD HH:mm'));
      expect(formatUbTime(iso)).toBe(there.format('HH:mm'));
    }
    expect(formatUbMinute('2026-12-27T16:00:00Z')).toBe('2026-12-28 00:00');
    expect(formatUbTime('2026-12-27T16:00:00Z')).toBe('00:00');
  });

  it('says so of what is no instant, as dayjs does', () => {
    expect(formatUbMinute('')).toBe('Invalid Date');
    expect(formatUbTime('soon')).toBe('Invalid Date');
  });
});
