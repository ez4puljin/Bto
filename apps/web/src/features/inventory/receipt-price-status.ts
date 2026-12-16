import { type components } from '@tugeel/api-client';
import { useQuery } from '@tanstack/react-query';
import { useApiClient } from '@/app/api-client-context';
import { unwrap } from '@/lib/problem';
import { type ReceiptDetail } from './api';

export type ReceiptPriceReview = components['schemas']['ReceiptPriceReview'];

/**
 * Who reviewed each product's price of a posted receipt (ADR-0368). Under the review page's own
 * key, so an answer there refreshes it; an edit or a price check of the receipt asks again.
 */
export function useReceiptPriceReviews(detail: ReceiptDetail) {
  const api = useApiClient();
  return useQuery({
    queryKey: [
      'price-reviews',
      'receipt',
      detail.id,
      detail.costingVersion,
      detail.revisions?.length ?? 0,
    ],
    enabled: detail.status === 'POSTED',
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/pricing/reviews/receipts/{receiptId}', {
          params: { path: { receiptId: detail.id } },
          signal,
        }),
      ),
  });
}

/** «8/10»: answered out of the prices a person answers; null when none of them needs one. */
export function reviewProgress(
  reviews: readonly ReceiptPriceReview[] | undefined,
): { reviewed: number; total: number } | null {
  const reviewed = (reviews ?? []).filter((row) => row.status === 'REVIEWED').length;
  const total = reviewed + (reviews ?? []).filter((row) => row.status === 'WAITING').length;
  return total === 0 ? null : { reviewed, total };
}
