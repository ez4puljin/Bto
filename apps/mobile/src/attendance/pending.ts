import type { AttendanceKind, OfflineClock } from '@tugeel/shared/hr';
import type { LaterEntry } from '../later/queue';

/**
 * A punch pressed while the phone could not reach the server (ADR-0366): kept on the phone with
 * the place it was pressed at, and sent once the server answers. The server dates it by the time
 * the phone measured since the press, never by the phone's clock alone.
 */
export interface PendingPunch extends LaterEntry {
  kind: AttendanceKind;
  lat: string;
  lng: string;
  accuracyM: number | null;
  /** The phone's steady clock (`performance.now()`) at the press, and the app run it belongs to. */
  mono: number;
  run: string;
}

/** The two clocks agree within this when nothing moved the phone's clock. */
export const CLOCKS_AGREE_MS = 2 * 60_000;

/**
 * The time from the press to now, and how it was measured. In the same app run the steady clock
 * and the phone's clock are both read: when they agree it is STEADY (nobody moved the phone's
 * clock); otherwise, and after the app was closed, the phone's clock is all there is (PHONE), which
 * the office sees beside the punch.
 */
export function elapsedOf(
  punch: Pick<PendingPunch, 'writtenAt' | 'mono' | 'run'>,
  now: { wall: number; mono: number; run: string },
): { elapsedMs: number; clock: OfflineClock } {
  const wall = Math.max(0, Math.round(now.wall - Date.parse(punch.writtenAt)));
  if (punch.run === now.run && now.mono >= punch.mono) {
    const steady = Math.round(now.mono - punch.mono);
    if (Math.abs(wall - steady) <= CLOCKS_AGREE_MS) return { elapsedMs: steady, clock: 'STEADY' };
  }
  return { elapsedMs: wall, clock: 'PHONE' };
}

export function isPendingPunch(value: unknown): value is PendingPunch {
  if (typeof value !== 'object' || value === null) return false;
  const p = value as Partial<PendingPunch>;
  return (
    typeof p.key === 'string' &&
    typeof p.writtenAt === 'string' &&
    (p.status === 'waiting' || p.status === 'refused') &&
    (p.kind === 'IN' || p.kind === 'OUT') &&
    typeof p.lat === 'string' &&
    typeof p.lng === 'string' &&
    typeof p.mono === 'number' &&
    typeof p.run === 'string'
  );
}

/** The state the phone shows: the last waiting punch's, else the server's. */
export function stateWith(
  server: 'IN' | 'OUT' | null,
  pending: readonly PendingPunch[],
): 'IN' | 'OUT' | null {
  const waiting = pending.filter((punch) => punch.status === 'waiting');
  return waiting.at(-1)?.kind ?? server;
}
