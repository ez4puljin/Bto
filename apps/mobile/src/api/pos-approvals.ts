import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { components } from '@tugeel/api-client';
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
