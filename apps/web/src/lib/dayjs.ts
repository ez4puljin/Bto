import dayjs from 'dayjs';
import timezone from 'dayjs/plugin/timezone';
import utc from 'dayjs/plugin/utc';
import 'dayjs/locale/mn';

dayjs.extend(utc);
dayjs.extend(timezone);
dayjs.locale('mn');

/** Business dates and times are shown in Ulaanbaatar time (docs/architecture.md §12). */
export const BUSINESS_TZ = 'Asia/Ulaanbaatar';

export function formatUbDateTime(epochMs: number): string {
  return dayjs(epochMs).tz(BUSINESS_TZ).format('YYYY-MM-DD HH:mm:ss');
}

/** An instant as Ulaanbaatar date and minute, «2026-11-04 09:07» (the HR requests, ADR-0144). */
export function formatUbMinute(iso: string): string {
  const at = ubParts(iso);
  return at ? `${at.year}-${at.month}-${at.day} ${at.hour}:${at.minute}` : 'Invalid Date';
}

/** One formatter for all of them: `dayjs.tz` makes a new one for every instant, far dearer. */
const wallClock = new Intl.DateTimeFormat('en-US', {
  timeZone: BUSINESS_TZ,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

function ubParts(iso: string): Partial<Record<Intl.DateTimeFormatPartTypes, string>> | null {
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return null;
  return Object.fromEntries(wallClock.formatToParts(at).map(({ type, value }) => [type, value]));
}

/** The Ulaanbaatar wall-clock time of an instant, «09:07» (the attendance pages, ADR-0131). */
export function formatUbTime(iso: string): string {
  const at = ubParts(iso);
  return at ? `${at.hour}:${at.minute}` : 'Invalid Date';
}

/** The instant of an Ulaanbaatar date and wall-clock time («2026-10-31», «09:07») as ISO. */
export function ubInstant(date: string, time: string): string {
  return dayjs.tz(`${date}T${time}`, BUSINESS_TZ).toISOString();
}

/** Today's date in Ulaanbaatar, `YYYY-MM-DD` (a date filter's default). */
export function ubTodayDate(): string {
  return dayjs().tz(BUSINESS_TZ).format('YYYY-MM-DD');
}

/** Today in Ulaanbaatar with its weekday, e.g. "2026-10-13, Мягмар" (the home page). */
export function formatUbToday(): string {
  return dayjs().tz(BUSINESS_TZ).format('YYYY-MM-DD, dddd');
}
