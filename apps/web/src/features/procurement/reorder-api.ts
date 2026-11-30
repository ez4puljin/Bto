import { keepPreviousData, useInfiniteQuery } from '@tanstack/react-query';
import { type components } from '@tugeel/api-client';
import { useApiClient } from '@/app/api-client-context';
import { unwrap } from '@/lib/problem';

type Schemas = components['schemas'];
export type ReorderRow = Schemas['ReorderRow'];
export type ReorderLocationRow = Schemas['ReorderLocationRow'];
export type ReorderPage = Schemas['ReorderPage'];
export type ReorderStatus = ReorderRow['status'];
export type ReorderStatusFilter = 'ATTENTION' | 'ALL' | 'OUT' | 'LOW';

export const REORDER_STATUS_FILTERS: readonly ReorderStatusFilter[] = [
  'ATTENTION',
  'ALL',
  'OUT',
  'LOW',
];

export interface ReorderFilter {
  warehouseId?: number;
  storesOnly?: boolean;
  status: ReorderStatusFilter;
  supplierId?: number;
  categoryId?: number;
  q?: string;
}

/** The window refreshes itself this often while its tab is in view (ADR-0257). */
export const REORDER_REFRESH_MS = 15_000;

/**
 * «Захиалах барааны хяналт» (ADR-0257): pages of 100 by cursor; every loaded page is fetched again
 * every 15 seconds while the tab is visible (React Query pauses the interval in a hidden tab), and
 * the rows on screen stay while a new filter loads.
 */
export function useReorder(filter: ReorderFilter) {
  const api = useApiClient();
  return useInfiniteQuery({
    queryKey: ['procurement', 'reorder', filter],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) =>
      unwrap(
        await api.GET('/api/v1/procurement/reorder', {
          params: {
            query: {
              ...filter,
              storesOnly: filter.storesOnly || undefined,
              q: filter.q || undefined,
              cursor: pageParam,
              limit: 100,
            },
          },
          signal,
        }),
      ),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
    refetchInterval: REORDER_REFRESH_MS,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
  });
}
