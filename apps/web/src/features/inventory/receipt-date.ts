import { addDays, isIsoDate } from '@tugeel/shared/time';
import type { ReceiptDetail } from './api';

const DAYS_BEFORE = 60;
const DAYS_AFTER = 7;

/**
 * A delivery note's date far from the day its goods came is most often a mistyped year (live,
 * 2026-12: seven receipts dated 2020, 2021 or 2025). It is only pointed out, never refused.
 */
export function isOddReceiptDate(date: string | null, receivedOn: string): boolean {
  if (!date || !isIsoDate(date)) return false;
  return date < addDays(receivedOn, -DAYS_BEFORE) || date > addDays(receivedOn, DAYS_AFTER);
}

/** The day a receipt's goods are awaited on: a draft's typed day, else its earliest awaited line's. */
export function expectedDayOf(detail: ReceiptDetail): string | null {
  if (detail.status === 'DRAFT') return detail.expectedOn;
  const days = detail.lines.flatMap((line) =>
    line.awaited && line.expectedOn ? [line.expectedOn] : [],
  );
  return days.sort()[0] ?? null;
}
