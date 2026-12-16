import { describe, expect, it } from 'vitest';
import {
  CLOCKS_AGREE_MS,
  elapsedOf,
  isPendingPunch,
  type PendingPunch,
  stateWith,
} from './pending';

const punch = (fields: Partial<PendingPunch> = {}): PendingPunch => ({
  key: 'k',
  writtenAt: '2026-12-15T01:00:00.000Z',
  status: 'waiting',
  problem: null,
  tries: 0,
  kind: 'IN',
  lat: '49.634500',
  lng: '100.162300',
  accuracyM: 12,
  mono: 1_000,
  run: 'run-1',
  ...fields,
});

const pressed = Date.parse('2026-12-15T01:00:00.000Z');

describe('elapsedOf', () => {
  it('trusts the steady clock in the same run while the two clocks agree', () => {
    expect(
      elapsedOf(punch(), { wall: pressed + 600_000, mono: 1_000 + 599_500, run: 'run-1' }),
    ).toEqual({ elapsedMs: 599_500, clock: 'STEADY' });
  });

  it('falls back to the phone clock when the clocks disagree (a moved clock, a sleep)', () => {
    // The phone's clock was set 40 minutes back before the press and put right before the send.
    const wall = pressed + 50 * 60_000;
    const mono = 1_000 + 10 * 60_000;
    expect(Math.abs(wall - pressed - (mono - 1_000))).toBeGreaterThan(CLOCKS_AGREE_MS);
    expect(elapsedOf(punch(), { wall, mono, run: 'run-1' })).toEqual({
      elapsedMs: 50 * 60_000,
      clock: 'PHONE',
    });
  });

  it('uses the phone clock after the app was closed, never a negative time', () => {
    expect(elapsedOf(punch(), { wall: pressed + 5_000, mono: 10, run: 'run-2' })).toEqual({
      elapsedMs: 5_000,
      clock: 'PHONE',
    });
    expect(elapsedOf(punch(), { wall: pressed - 60_000, mono: 10, run: 'run-2' })).toEqual({
      elapsedMs: 0,
      clock: 'PHONE',
    });
  });
});

describe('stateWith', () => {
  it('follows the last waiting punch, else the server', () => {
    expect(stateWith(null, [])).toBeNull();
    expect(stateWith('OUT', [punch({ kind: 'IN' })])).toBe('IN');
    expect(stateWith('IN', [punch({ kind: 'IN' }), punch({ key: 'k2', kind: 'OUT' })])).toBe('OUT');
    expect(stateWith('IN', [punch({ kind: 'OUT', status: 'refused' })])).toBe('IN');
  });
});

describe('isPendingPunch', () => {
  it('reads back only whole punches', () => {
    expect(isPendingPunch(punch())).toBe(true);
    expect(isPendingPunch({ ...punch(), kind: 'LUNCH' })).toBe(false);
    expect(isPendingPunch(null)).toBe(false);
  });
});
