import type { components } from '@tugeel/api-client';
import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { useApiClient } from '@/app/api-client-context';
import { unwrap } from '@/lib/problem';

// Store receivings (ADR-0272): the sellers' delivery notes from the staff app and the floor
// organizer's review. Every write refreshes `['store-receivings']`.

export type StoreReceivingSummary = components['schemas']['StoreReceivingSummary'];
export type StoreReceivingDetail = components['schemas']['StoreReceivingDetail'];
export type StoreReceivingLine = components['schemas']['StoreReceivingLine'];
export type StoreReceivingStatus = StoreReceivingSummary['status'];

const KEY = ['store-receivings'] as const;

export interface StoreReceivingFilter {
  status?: StoreReceivingStatus;
  supplierId?: number;
}

export function useStoreReceivingContext() {
  const api = useApiClient();
  return useQuery({
    queryKey: [...KEY, 'context'],
    queryFn: async ({ signal }) =>
      unwrap(await api.GET('/api/v1/store-receivings/context', { signal })),
    staleTime: 60_000,
  });
}

export function useStoreReceivings(filter: StoreReceivingFilter) {
  const api = useApiClient();
  return useInfiniteQuery({
    queryKey: [...KEY, 'list', filter],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) =>
      unwrap(
        await api.GET('/api/v1/store-receivings', {
          params: { query: { ...filter, cursor: pageParam, limit: 50 } },
          signal,
        }),
      ),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
  });
}

export function useStoreReceiving(id: number | null) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...KEY, 'detail', id],
    enabled: id !== null,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/store-receivings/{id}', {
          params: { path: { id: id ?? 0 } },
          signal,
        }),
      ),
  });
}

export function useStoreReceivingMutations() {
  const api = useApiClient();
  const queryClient = useQueryClient();
  const done = () => queryClient.invalidateQueries({ queryKey: KEY });
  return {
    /** OPEN → SUBMITTED, SUBMITTED → APPROVED, or either → CANCELLED. */
    step: useMutation({
      mutationFn: async ({ id, step }: { id: number; step: 'approve' | 'cancel' | 'submit' }) => {
        const params = { params: { path: { id } } };
        if (step === 'approve') {
          return unwrap(await api.POST('/api/v1/store-receivings/{id}/approve', params));
        }
        if (step === 'cancel') {
          return unwrap(await api.POST('/api/v1/store-receivings/{id}/cancel', params));
        }
        return unwrap(await api.POST('/api/v1/store-receivings/{id}/submit', params));
      },
      onSuccess: done,
    }),
    returnToSeller: useMutation({
      mutationFn: async ({ id, reason }: { id: number; reason: string }) =>
        unwrap(
          await api.POST('/api/v1/store-receivings/{id}/return', {
            params: { path: { id } },
            body: { reason },
          }),
        ),
      onSuccess: done,
    }),
    putLine: useMutation({
      mutationFn: async ({
        id,
        body,
      }: {
        id: number;
        body: components['schemas']['PutStoreReceivingLineDto'];
      }) =>
        unwrap(
          await api.PUT('/api/v1/store-receivings/{id}/lines', {
            params: { path: { id } },
            body,
          }),
        ),
      onSuccess: done,
    }),
    deleteLine: useMutation({
      mutationFn: async ({ id, lineId }: { id: number; lineId: number }) =>
        unwrap(
          await api.DELETE('/api/v1/store-receivings/{id}/lines/{lineId}', {
            params: { path: { id, lineId } },
          }),
        ),
      onSuccess: done,
    }),
  };
}
