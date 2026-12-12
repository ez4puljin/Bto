import dayjs from 'dayjs';
import { PriceLabelCard } from '@/components/price-label-card';
import { BUSINESS_TZ } from '@/lib/dayjs';
import type { PriceLabelPrint } from './print-context';

/**
 * A shelf price label from «Үнэ шалгах» (owner 2026-12-06), on the till's own printer at the
 * receipt's width. The label itself is Bto's one label (`PriceLabelCard`), the same the office's
 * sheets print (owner 2026-12-12).
 */
export function PriceLabelSlip({
  label,
  printedAt,
}: {
  label: PriceLabelPrint;
  printedAt: string;
}) {
  return (
    <PriceLabelCard
      className="text-base"
      label={{ ...label, date: dayjs(printedAt).tz(BUSINESS_TZ).format('YYYY-MM-DD') }}
    />
  );
}
