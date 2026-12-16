import { type components } from '@tugeel/api-client';
import mn from '@tugeel/shared/i18n/mn.json';
import { render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { i18n } from '@/lib/i18n';
import { PriceReviewLine } from './receipt-price-reviews';
import { reviewProgress } from './receipt-price-status';

const allowed = vi.hoisted(() => ({ review: true }));
vi.mock('@/app/auth-context', () => ({ useHasPermission: () => allowed.review }));

const row = (over: Partial<Parameters<typeof PriceReviewLine>[0]['review'] & object>) => ({
  productId: 1,
  status: 'WAITING' as components['schemas']['ReceiptPriceReview']['status'],
  reviewedBy: null,
  reviewedAt: null,
  previousBy: null,
  previousAt: null,
  ...over,
});
const show = (review: ReturnType<typeof row> | undefined) =>
  render(
    <I18nextProvider i18n={i18n}>
      <MemoryRouter>
        <PriceReviewLine review={review} receiptNumber="R-1" />
      </MemoryRouter>
    </I18nextProvider>,
  );

describe('a receipt line’s price review', () => {
  beforeEach(() => {
    allowed.review = true;
  });

  it('names the reviewer', () => {
    show(row({ status: 'REVIEWED', reviewedBy: 'Үнэ Хянагч', reviewedAt: '2026-12-16T03:30:00Z' }));
    expect(screen.getByText(/Үнэ Хянагч/)).toHaveTextContent('Үнэ хянасан');
  });

  it('links a waiting price to the review, with the earlier reviewer', () => {
    show(row({ previousBy: 'Үнэ Хянагч', previousAt: '2026-12-16T03:30:00Z' }));
    expect(
      screen.getByRole('link', { name: mn.inventory.receipt.priceReview.waiting }),
    ).toHaveAttribute('href', '/pricing/reviews?c_receipt=R-1');
    expect(screen.getByText(/Үнэ Хянагч/)).toBeInTheDocument();
  });

  it('gives no link to who may not review, and nothing without a status', () => {
    allowed.review = false;
    show(row({}));
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.getByText(mn.inventory.receipt.priceReview.waiting)).toBeInTheDocument();
    expect(show(undefined).container).toBeEmptyDOMElement();
  });

  it('counts the answered out of those a person answers', () => {
    expect(reviewProgress(undefined)).toBeNull();
    expect(reviewProgress([row({ status: 'AUTO' })])).toBeNull();
    expect(reviewProgress([row({ status: 'REVIEWED' }), row({}), row({ status: 'AUTO' })])).toEqual(
      { reviewed: 1, total: 2 },
    );
  });
});
