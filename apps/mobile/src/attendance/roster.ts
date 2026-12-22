import type { SwapStatus } from '@tugeel/shared/hr';
import type { RosterCell } from '../api/roster';
import { monthOf } from '../dates/dates';
import type { Tone } from '../ui/staff-kit';

// «Миний ээлж» (ADR-0391): the pure parts, tested without a phone.

export const SWAP_TONE: Record<SwapStatus, Tone> = {
  PENDING_PEER: 'info',
  PENDING_MANAGER: 'warn',
  APPROVED: 'ok',
  REJECTED: 'bad',
  CANCELLED: 'neutral',
};

/** A day as a row says it: its hours, a day off, hours of one's own choice, or nothing typed. */
export type DayFace =
  { kind: 'SHIFT'; start: string; end: string } | { kind: 'OFF' | 'FLEXIBLE' | 'NONE' };

/** The company's general hours are nobody's shift: the leader has typed nothing for that day. */
export function faceOf(cell: RosterCell): DayFace {
  if (cell.source === 'COMPANY') return { kind: 'NONE' };
  if (!cell.works) return { kind: 'OFF' };
  if (cell.start === null || cell.end === null) return { kind: 'FLEXIBLE' };
  return { kind: 'SHIFT', start: cell.start, end: cell.end };
}

/** The days up to the last one with a shift or a day off, never less than a week, by month. */
export function shownMonths(
  days: readonly RosterCell[],
): { month: string; days: readonly RosterCell[] }[] {
  const last = days.findLastIndex((day) => day.source !== 'COMPANY');
  if (last < 0) return [];
  const months = new Map<string, RosterCell[]>();
  for (const day of days.slice(0, Math.max(last + 1, 7))) {
    const month = monthOf(day.date);
    const list = months.get(month);
    if (list) list.push(day);
    else months.set(month, [day]);
  }
  return [...months].map(([month, list]) => ({ month, days: list }));
}

/** Two people's day may be swapped: at least one works, and not the same hours. */
export function swappable(own: RosterCell, peer: RosterCell): boolean {
  if (own.works !== peer.works) return true;
  return own.works && (own.start !== peer.start || own.end !== peer.end);
}
