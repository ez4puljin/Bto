import { type components, idempotencyKey } from '@tugeel/api-client';
import type { StoreReceivingDeleteReason } from '@tugeel/shared/inventory';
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
      mutationFn: async ({
        id,
        lineId,
        reason,
      }: {
        id: number;
        lineId: number;
        reason?: StoreReceivingDeleteReason;
      }) =>
        unwrap(
          await api.DELETE('/api/v1/store-receivings/{id}/lines/{lineId}', {
            params: { path: { id, lineId }, query: reason ? { reason } : {} },
          }),
        ),
      onSuccess: done,
    }),
    /** Moves a line of the day to another supplier (owner 2026-12-09). */
    move: useMutation({
      mutationFn: async ({
        id,
        lineId,
        supplierId,
      }: {
        id: number;
        lineId: number;
        supplierId: number;
      }) =>
        unwrap(
          await api.POST('/api/v1/store-receiving-batches/{id}/lines/{lineId}/move', {
            params: { path: { id, lineId } },
            body: { supplierId },
          }),
        ),
      onSuccess: done,
    }),
  };
}

// The day's receivings (ADR-0307): the floor organizer opens a day for a supermarket place, the
// sellers enter its suppliers' goods, the organizer matches each supplier and closes the day.

export type StoreReceivingBatchSummary = components['schemas']['StoreReceivingBatchSummary'];
export type StoreReceivingBatchDetail = components['schemas']['StoreReceivingBatchDetail'];
export type StoreReceivingBatchSupplier = components['schemas']['StoreReceivingBatchSupplier'];
export type StoreReceivingBatchStatus = StoreReceivingBatchSummary['status'];
export type StoreReceivingStats = components['schemas']['StoreReceivingStats'];
export type StoreReceivingDayWork = components['schemas']['StoreReceivingDayWork'];
export type StoreReceivingDayStaff = components['schemas']['StoreReceivingDayStaff'];

export function useStoreReceivingBatches(filter: { status?: StoreReceivingBatchStatus }) {
  const api = useApiClient();
  return useInfiniteQuery({
    queryKey: [...KEY, 'batches', filter],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) =>
      unwrap(
        await api.GET('/api/v1/store-receiving-batches', {
          params: { query: { ...filter, cursor: pageParam, limit: 50 } },
          signal,
        }),
      ),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
  });
}

export function useStoreReceivingBatch(id: number | null) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...KEY, 'batch', id],
    enabled: id !== null,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/store-receiving-batches/{id}', {
          params: { path: { id: id ?? 0 } },
          signal,
        }),
      ),
    // Several sellers enter at once: the organizer's view follows them.
    refetchInterval: 15_000,
  });
}

/** Each person's work inside a day and the organizer's corrections (owner 2026-12-13). */
export function useStoreReceivingDayWork(id: number | null, enabled: boolean) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...KEY, 'batch-work', id],
    enabled: enabled && id !== null,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/store-receiving-batches/{id}/work', {
          params: { path: { id: id ?? 0 } },
          signal,
        }),
      ),
    refetchInterval: 30_000,
    placeholderData: keepPreviousData,
  });
}

export function useStoreReceivingStats(month: string, enabled: boolean) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...KEY, 'stats', month],
    enabled,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/store-receiving-batches/stats', {
          params: { query: { month } },
          signal,
        }),
      ),
    placeholderData: keepPreviousData,
  });
}

export function useStoreReceivingBatchMutations() {
  const api = useApiClient();
  const queryClient = useQueryClient();
  const done = () => queryClient.invalidateQueries({ queryKey: KEY });
  return {
    create: useMutation({
      mutationFn: async ({
        key,
        ...body
      }: components['schemas']['CreateStoreReceivingBatchDto'] & { key: string }) =>
        unwrap(
          await api.POST('/api/v1/store-receiving-batches', {
            params: { header: idempotencyKey(key) },
            body,
          }),
        ),
      onSuccess: done,
    }),
    finish: useMutation({
      mutationFn: async ({ id, step }: { id: number; step: 'close' | 'cancel' }) => {
        const params = { params: { path: { id } } };
        return step === 'close'
          ? unwrap(await api.POST('/api/v1/store-receiving-batches/{id}/close', params))
          : unwrap(await api.POST('/api/v1/store-receiving-batches/{id}/cancel', params));
      },
      onSuccess: done,
    }),
  };
}
