import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import type { components, paths } from '@tugeel/api-client';
import { useSignedIn } from '../state/session';
import { unwrap } from './problem';

// ADR-0270: «Засварын код» — the head cashier's or the floor organizer's one-minute code, read
// again every two seconds so the next one shows once a till has used it; and «Касс засвар» — the
// camera operator's list of the tills' voids, each marked checked against the cameras.

type Schemas = components['schemas'];
export type ApprovalCode = Schemas['PosApprovalCode'];
export type ReviewVoid = Schemas['PosVoidDetail'];

export function useApprovalCode() {
  const { session } = useSignedIn();
  return useQuery({
    queryKey: ['pos', 'approval-code'] as const,
    refetchInterval: 2000,
    gcTime: 0,
    queryFn: async () => unwrap(await session.client.GET('/api/v1/pos/approval-codes/current')),
  });
}

const REVIEWS = ['pos', 'void-reviews'] as const;

/** The newest voids, unchecked (`false`) or checked (`true`). */
export function useVoidReviews(reviewed: boolean) {
  const { session } = useSignedIn();
  return useQuery({
    queryKey: [...REVIEWS, reviewed] as const,
    queryFn: async () =>
      unwrap(
        await session.client.GET('/api/v1/pos/void-reviews', {
          params: { query: { reviewed: reviewed ? 'true' : 'false', limit: 100 } },
        }),
      ),
  });
}

export type VoidReviewBody = Schemas['PosVoidReviewBody'];

/**
 * Marks one void checked with what was found — «Асуудал илэрсэн» or «Асуудалгүй» — and a few
 * words on it (ADR-0304); both lists are read again.
 */
export function useReviewVoid() {
  const { session } = useSignedIn();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, body }: { id: number; body: VoidReviewBody }) =>
      unwrap(
        await session.client.POST('/api/v1/pos/void-reviews/{id}', {
          params: { path: { id } },
          body,
        }),
      ),
    onSettled: () => void queryClient.invalidateQueries({ queryKey: REVIEWS }),
  });
}

// ADR-0343 (owner 2026-12-12): «Касс камер хяналт» — the camera operator checks yesterday's and
// today's till sales too, with the day's count against the quota of high- and low-amount receipts.

export type SaleReviewRow = Schemas['PosSaleReviewRow'];
export type SaleReviewDetail = Schemas['PosSaleReviewDetail'];
export type SaleReviewOverview = Schemas['PosSaleReviewOverview'];
type SaleReviewQuery = NonNullable<paths['/api/v1/pos/sale-reviews']['get']['parameters']['query']>;
export type SaleReviewDay = SaleReviewQuery['day'];
export type SaleReviewFilter = Omit<SaleReviewQuery, 'cursor' | 'limit'>;

const SALES = ['pos', 'sale-reviews'] as const;

export function useSaleReviewOverview(day: SaleReviewDay) {
  const { session } = useSignedIn();
  return useQuery({
    queryKey: [...SALES, 'overview', day] as const,
    queryFn: async () =>
      unwrap(
        await session.client.GET('/api/v1/pos/sale-reviews/overview', {
          params: { query: { day } },
        }),
      ),
  });
}

export function useSaleReviews(filter: SaleReviewFilter) {
  const { session } = useSignedIn();
  return useInfiniteQuery({
    queryKey: [...SALES, 'list', filter] as const,
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam }) =>
      unwrap(
        await session.client.GET('/api/v1/pos/sale-reviews', {
          params: { query: { ...filter, ...(pageParam ? { cursor: pageParam } : {}), limit: 50 } },
        }),
      ),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
  });
}

export function useSaleReview(id: number | null) {
  const { session } = useSignedIn();
  return useQuery({
    queryKey: [...SALES, 'detail', id] as const,
    enabled: id !== null,
    queryFn: async () =>
      unwrap(
        await session.client.GET('/api/v1/pos/sale-reviews/{id}', {
          params: { path: { id: id ?? 0 } },
        }),
      ),
  });
}

/** «Шалгасан» on a sale: what was found and a few words; the list and the quota are read again. */
export function useReviewSale() {
  const { session } = useSignedIn();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, body }: { id: number; body: VoidReviewBody }) =>
      unwrap(
        await session.client.POST('/api/v1/pos/sale-reviews/{id}', {
          params: { path: { id } },
          body,
        }),
      ),
    onSettled: () => void queryClient.invalidateQueries({ queryKey: SALES }),
  });
}
