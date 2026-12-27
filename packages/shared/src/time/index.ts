import dayjs from 'dayjs';
import timezone from 'dayjs/plugin/timezone';
import utc from 'dayjs/plugin/utc';

dayjs.extend(utc);
dayjs.extend(timezone);

/** Business dates (effective_date, report periods, billIdSuffix day) are Ulaanbaatar dates, UTC+8. */
export const BUSINESS_TZ = 'Asia/Ulaanbaatar';

/** The Ulaanbaatar calendar date of an instant as `YYYY-MM-DD`; never derive it from a UTC string. */
export function businessDate(at: Date = new Date()): string {
  return businessDateIn(BUSINESS_TZ, at);
}

/**
 * The calendar date of an instant in an IANA time zone as `YYYY-MM-DD`: the Finance Core dates by
 * each company's own `timezone`, never by BUSINESS_TZ (ADR-0069 #7, ADR-0070).
 */
export function businessDateIn(timeZone: string, at: Date = new Date()): string {
  const parts = calendarOf(timeZone).formatToParts(at);
  const part = (type: 'year' | 'month' | 'day') =>
    parts.find((entry) => entry.type === type)?.value ?? '';
  return `${part('year').padStart(4, '0')}-${part('month')}-${part('day')}`;
}

/**
 * One formatter per zone, kept: `dayjs.tz` makes a new one for every date, a hundred times dearer,
 * and a list asks for the date once or more per row.
 */
const calendars = new Map<string, Intl.DateTimeFormat>();
function calendarOf(timeZone: string): Intl.DateTimeFormat {
  let calendar = calendars.get(timeZone);
  if (!calendar) {
    calendar = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    calendars.set(timeZone, calendar);
  }
  return calendar;
}

/** An instant as Ulaanbaatar wall-clock time, `YYYY-MM-DD HH:mm`, for operators (CLI, logs). */
export function businessDateTime(at: Date): string {
  return dayjs(at).tz(BUSINESS_TZ).format('YYYY-MM-DD HH:mm');
}

/** The instant of an Ulaanbaatar wall-clock `YYYY-MM-DD HH:mm:ss`, as a bank statement writes it. */
export function businessInstant(wall: string): Date {
  return dayjs.tz(wall, BUSINESS_TZ).toDate();
}

/** The Ulaanbaatar calendar year of an instant, e.g. the `period` of yearly document numbers. */
export function businessYear(at: Date = new Date()): string {
  return dayjs(at).tz(BUSINESS_TZ).format('YYYY');
}

/** True for a real calendar date written as `YYYY-MM-DD`. */
export function isIsoDate(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && dayjs.utc(value).format('YYYY-MM-DD') === value;
}

/** A plain `YYYY-MM-DD` date moved by whole calendar days. */
export function addDays(date: string, days: number): string {
  return dayjs.utc(date).add(days, 'day').format('YYYY-MM-DD');
}

/** The number of days in a `YYYY-MM` month. */
export function daysInMonth(month: string): number {
  return dayjs.utc(`${month}-01`).daysInMonth();
}

/** The first day of the Ulaanbaatar month of an instant, e.g. the date of a monthly snapshot. */
export function businessMonthStart(at: Date = new Date()): string {
  return dayjs(at).tz(BUSINESS_TZ).startOf('month').format('YYYY-MM-DD');
}

/** A plain `YYYY-MM-DD` date moved by whole calendar months (the 31st becomes a shorter month's last day). */
export function addMonths(date: string, months: number): string {
  return dayjs.utc(date).add(months, 'month').format('YYYY-MM-DD');
}
