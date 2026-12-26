import { useTranslation } from 'react-i18next';
import { formatUbMinute } from '@/lib/dayjs';
import type { ReceivingPriceReview } from './receivings-api';

/**
 * How far the price review of matched notes is (ADR-0403): of one note, or of a day's notes
 * together. Nothing for a day without a matched note.
 */
export function PriceReviewCell({ notes }: { notes: readonly ReceivingPriceReview[] }) {
  const { t } = useTranslation();
  if (notes.length === 0) return null;
  const reviewed = notes.reduce((sum, note) => sum + note.reviewed, 0);
  const waiting = notes.reduce((sum, note) => sum + note.waiting, 0);
  const total = reviewed + waiting;
  const unchecked = notes.some((note) => !note.checked);
  const last = notes
    .flatMap((note) => (note.lastReviewedAt === null ? [] : [note.lastReviewedAt]))
    .sort()
    .at(-1);
  const names = [...new Set(notes.flatMap((note) => note.reviewedByNames))];
  const tone =
    waiting > 0
      ? 'text-warning'
      : unchecked || total === 0
        ? 'text-muted-foreground'
        : 'text-success';
  const state =
    waiting > 0
      ? t('pos.receivingDays.review.progress', { reviewed, total })
      : unchecked
        ? t('pos.receivingDays.review.unchecked')
        : total === 0
          ? t('pos.receivingDays.review.none')
          : t('pos.receivingDays.review.done');
  const by =
    last === undefined
      ? null
      : t('pos.receivingDays.review.by', { names: names.join(', '), date: formatUbMinute(last) });
  return (
    <span className={`block ${tone}`} title={by ?? undefined}>
      {state}
      {by ? <span className="block truncate text-xs text-muted-foreground">{by}</span> : null}
    </span>
  );
}
