import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useHasPermission } from '@/app/auth-context';
import { formatUbMinute } from '@/lib/dayjs';
import { type ReceiptPriceReview } from './receipt-price-status';

/** The line under a product's name: «Үнэ хянасан: Энхтуяа · 12-16 11:30». */
export function PriceReviewLine({
  review,
  receiptNumber,
}: {
  review: ReceiptPriceReview | undefined;
  receiptNumber: string | null;
}) {
  const { t } = useTranslation();
  const canReview = useHasPermission('pricing.prices.manage');
  if (!review) return null;
  const none = t('common.none');
  if (review.status === 'REVIEWED') {
    return (
      <span className="block text-[0.8125rem] text-success">
        {t('inventory.receipt.priceReview.reviewed', {
          name: review.reviewedBy ?? none,
          date: review.reviewedAt ? formatUbMinute(review.reviewedAt) : none,
        })}
      </span>
    );
  }
  const before = review.previousAt
    ? ` · ${t('inventory.receipt.priceReview.before', {
        name: review.previousBy ?? none,
        date: formatUbMinute(review.previousAt),
      })}`
    : null;
  if (review.status === 'WAITING') {
    const text = t('inventory.receipt.priceReview.waiting');
    return (
      <span className="block text-[0.8125rem] text-muted-foreground">
        {canReview && receiptNumber ? (
          <Link
            className="font-medium text-warning underline-offset-2 hover:underline"
            to={`/pricing/reviews?c_receipt=${encodeURIComponent(receiptNumber)}`}
          >
            {text}
          </Link>
        ) : (
          <span className="font-medium text-warning">{text}</span>
        )}
        {before}
      </span>
    );
  }
  return (
    <span className="block text-[0.8125rem] text-muted-foreground">
      {t(`inventory.receipt.priceReview.${review.status === 'AUTO' ? 'auto' : 'replaced'}`)}
      {before}
    </span>
  );
}
