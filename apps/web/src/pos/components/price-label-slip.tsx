import dayjs from 'dayjs';
import { useTranslation } from 'react-i18next';
import { BUSINESS_TZ } from '@/lib/dayjs';
import { formatQty, formatTugrik } from '@/lib/money';
import type { PriceLabelPrint } from './print-context';

/**
 * A shelf price label from «Үнэ шалгах» (owner 2026-12-06), on the till's own printer at the
 * receipt's width: the name, the price a shopper reads from the aisle, the wholesale price with
 * its quantity, the code and the day — the same facts as the office's labels (ADR-0182).
 */
export function PriceLabelSlip({
  label,
  printedAt,
}: {
  label: PriceLabelPrint;
  printedAt: string;
}) {
  const { t } = useTranslation();
  return (
    <article
      aria-label={t('posKiosk.priceCheck.printLabel')}
      // A solid frame (owner 2026-12-06) so the label is cut and read as one card on the shelf.
      className="w-full space-y-1 rounded-md border-2 border-foreground bg-background px-3 py-2.5 text-foreground"
    >
      <p className="line-clamp-2 text-[0.9375rem] leading-tight font-semibold">{label.name}</p>
      <p className="font-mono text-[2rem] leading-none font-bold">{formatTugrik(label.price)}</p>
      {label.bulk ? (
        <p className="text-[0.8125rem] font-medium">
          {t('pricing.labels.bulk', {
            qty: formatQty(label.bulk.qty),
            unit: label.unit,
            price: formatTugrik(label.bulk.price),
          })}
        </p>
      ) : null}
      <p className="flex justify-between gap-2 border-t border-foreground pt-1 font-mono text-[0.6875rem]">
        <span>{t('pricing.labels.code', { sku: label.sku, unit: label.unit })}</span>
        <span>{dayjs(printedAt).tz(BUSINESS_TZ).format('YYYY-MM-DD')}</span>
      </p>
    </article>
  );
}
