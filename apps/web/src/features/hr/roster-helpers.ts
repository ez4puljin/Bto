import type { RosterShift, ShiftHours } from '@tugeel/shared/hr';
import { addDays, daysInMonth } from '@tugeel/shared/time';
import { useTranslation } from 'react-i18next';
import { weekdayOf } from '@/lib/calendar';
import { WEEKDAYS } from './hr-helpers';
import type { HrRosterCell, HrRosterCellRequest } from './roster-api';

/*
 * What the roster's grid, its brushes and the swaps share (ADR-0391).
 */

export const ROSTER_VIEWS = ['WEEK', 'MONTH'] as const;
export type RosterView = (typeof ROSTER_VIEWS)[number];

/** The days a view shows around a date: its week from Monday, or its month. */
export function rangeOf(view: RosterView, date: string): { from: string; to: string } {
  if (view === 'MONTH') {
    const month = date.slice(0, 7);
    return { from: `${month}-01`, to: `${month}-${String(daysInMonth(month)).padStart(2, '0')}` };
  }
  const from = addDays(date, -weekdayOf(date));
  return { from, to: addDays(from, 6) };
}

export function datesIn(range: { from: string; to: string }): string[] {
  const dates: string[] = [];
  for (let date = range.from; date <= range.to; date = addDays(date, 1)) dates.push(date);
  return dates;
}

/** A day as the grid draws it: what is typed, or the draft over it. */
export interface DayFace {
  kind: 'SHIFT' | 'OFF' | 'NONE';
  /** The person's own weekly schedule or the company's hours, not a typed shift. */
  inherited: boolean;
  hours: ShiftHours | null;
}

const hoursOf = (cell: HrRosterCell): ShiftHours | null =>
  cell.start !== null && cell.end !== null
    ? { start: cell.start, end: cell.end, breakMinutes: cell.breakMinutes }
    : null;

export function faceOf(cell: HrRosterCell, draft: HrRosterCellRequest | undefined): DayFace {
  if (draft?.kind === 'SHIFT') {
    return { kind: 'SHIFT', inherited: false, hours: draft.shift ?? null };
  }
  if (draft?.kind === 'OFF') return { kind: 'OFF', inherited: false, hours: null };
  if (draft?.kind === 'CLEAR') return { kind: 'NONE', inherited: true, hours: null };
  if (cell.source === 'COMPANY') return { kind: 'NONE', inherited: true, hours: null };
  return {
    kind: cell.works ? 'SHIFT' : 'OFF',
    inherited: cell.source !== 'ROSTER',
    hours: hoursOf(cell),
  };
}

export const sameHours = (a: ShiftHours | null, b: ShiftHours | null): boolean =>
  a === b ||
  (a !== null &&
    b !== null &&
    a.start === b.start &&
    a.end === b.end &&
    a.breakMinutes === b.breakMinutes);

/** The place of the named shift with these hours, or -1. */
export const shiftIndex = (shifts: readonly RosterShift[], hours: ShiftHours | null): number =>
  hours === null ? -1 : shifts.findIndex((shift) => sameHours(shift, hours));

/** A named shift's colour: by its place in the list, the text staying in the page's ink. */
const TINTS = [
  'bg-chart-1/15',
  'bg-chart-4/20',
  'bg-chart-2/20',
  'bg-chart-3/20',
  'bg-chart-5/25',
] as const;
export const tintOf = (index: number): string =>
  index < 0 ? 'bg-fill' : (TINTS[index % TINTS.length] ?? 'bg-fill');

/** «12.25 Пү». */
export function useDayName() {
  const { t } = useTranslation();
  return (date: string): string =>
    `${date.slice(5).replace('-', '.')} ${t(`hr.weekdays.${WEEKDAYS[weekdayOf(date)] ?? 'd0'}`)}`;
}

/** «Өглөө», «10:00–15:00», «Амарна» or «Ээлжгүй». */
export function useFaceText(shifts: readonly RosterShift[]) {
  const { t } = useTranslation();
  return (face: DayFace): string => {
    if (face.kind === 'OFF') return t('hr.roster.off');
    if (face.kind === 'NONE') return t('hr.roster.none');
    if (face.hours === null) return t('hr.roster.flexible');
    return shifts[shiftIndex(shifts, face.hours)]?.name ?? `${face.hours.start}–${face.hours.end}`;
  };
}
