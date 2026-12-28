import { businessDate } from '@tugeel/shared/time';
import { useTranslation } from 'react-i18next';
import { isOddReceiptDate } from './receipt-date';

/** The line under the date asking to look at it again; nothing for an ordinary date. */
export function ReceiptDateHint(props: { date: string | null; receivedOn?: string | null }) {
  const { t } = useTranslation();
  if (!isOddReceiptDate(props.date, props.receivedOn ?? businessDate())) return null;
  return (
    <span role="status" className="text-xs text-warning">
      {t('inventory.receipt.form.dateOdd', { date: props.date })}
    </span>
  );
}
