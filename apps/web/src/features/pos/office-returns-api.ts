import { type components, idempotencyKey } from '@tugeel/api-client';
import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { useApiClient } from '@/app/api-client-context';
import { unwrap } from '@/lib/problem';

// «Супермаркетын буцаалт» (ADR-0350): a till's sale taken back at the office. Every write
// refreshes `['pos-office-returns']`, the sales and the stock it moved.

export type OfficeReturn = components['schemas']['PosOfficeReturn'];
export type OfficeReturnDetail = components['schemas']['PosOfficeReturnDetail'];
export type OfficeReturnRequest = components['schemas']['PosOfficeReturnRequest'];
export type OfficeReturnQuote = components['schemas']['PosOfficeReturnQuote'];
export type OfficeReturnSettings = components['schemas']['PosOfficeReturnSettings'];
export type OfficeReturnableSale = components['schemas']['PosOfficeReturnableSale'];
export type OfficeReturnableLine = components['schemas']['PosOfficeReturnableLine'];
export type OfficeReturnMode = OfficeReturn['mode'];

const KEY = ['pos-office-returns'] as const;

export function useOfficeReturnSettings() {
  const api = useApiClient();
  return useQuery({
    queryKey: [...KEY, 'settings'],
    queryFn: async ({ signal }) =>
      unwrap(await api.GET('/api/v1/pos/office-returns/settings', { signal })),
    staleTime: 60_000,
  });
}

/** The sale of a typed receipt number; nothing is asked while the number is empty. */
export function useReturnableSale(number: string) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...KEY, 'sale', number],
    enabled: number !== '',
    retry: false,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/pos/office-returns/sale', {
          params: { query: { number } },
          signal,
        }),
      ),
  });
}

/** The live sums of what is being chosen; `body` null while nothing is chosen. */
export function useOfficeReturnQuote(body: OfficeReturnRequest | null) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...KEY, 'quote', body],
    enabled: body !== null,
    retry: false,
    placeholderData: keepPreviousData,
    queryFn: async ({ signal }) => {
      if (body === null) throw new Error('nothing chosen');
      return unwrap(await api.POST('/api/v1/pos/office-returns/quote', { body, signal }));
    },
  });
}

export function useOfficeReturns() {
  const api = useApiClient();
  return useInfiniteQuery({
    queryKey: [...KEY, 'list'],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) =>
      unwrap(
        await api.GET('/api/v1/pos/office-returns', {
          params: { query: { cursor: pageParam, limit: 30 } },
          signal,
        }),
      ),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
  });
}

export function useOfficeReturn(id: number | null) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...KEY, 'detail', id],
    enabled: id !== null,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/pos/office-returns/{id}', {
          params: { path: { id: id ?? 0 } },
          signal,
        }),
      ),
  });
}

export function useOfficeReturnMutations() {
  const api = useApiClient();
  const queryClient = useQueryClient();
  return {
    /** `key`: one per attempt the person makes (a retry of the same send reuses it). */
    create: useMutation({
      mutationFn: async ({ key, body }: { key: string; body: OfficeReturnRequest }) =>
        unwrap(
          await api.POST('/api/v1/pos/office-returns', {
            params: { header: idempotencyKey(key) },
            body,
          }),
        ),
      onSuccess: () =>
        Promise.all([
          queryClient.invalidateQueries({ queryKey: KEY }),
          queryClient.invalidateQueries({ queryKey: ['pos'] }),
        ]),
    }),
    saveSettings: useMutation({
      mutationFn: async (body: components['schemas']['PosOfficeReturnSettingsRequest']) =>
        unwrap(await api.PUT('/api/v1/pos/office-returns/settings', { body })),
      onSuccess: () => queryClient.invalidateQueries({ queryKey: KEY }),
    }),
  };
}
