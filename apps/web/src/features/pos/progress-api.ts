import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { components } from '@tugeel/api-client';
import type { SalesProgressPeriod } from '@tugeel/shared/pos';
import { useApiClient } from '@/app/api-client-context';
import { unwrap } from '@/lib/problem';

// «Борлуулалтын биелэлт» (ADR-0394): read again every two minutes while the page is in front.

type Schemas = components['schemas'];
export type SalesProgress = Schemas['SalesProgress'];
export type SalesProgressPlace = Schemas['SalesProgressPlace'];
export type SalesProgressEntry = Schemas['SalesProgressEntry'];
export type SalesProgressProduct = Schemas['SalesProgressProduct'];
export type SalesProgressTill = Schemas['SalesProgressTill'];

const REFRESH = { refetchInterval: 120_000, placeholderData: keepPreviousData } as const;

export function useSalesProgress(period: SalesProgressPeriod) {
  const api = useApiClient();
  return useQuery({
    queryKey: ['store-kpi', 'progress', period],
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/reports/sales-progress', { params: { query: { period } }, signal }),
      ),
    ...REFRESH,
  });
}

export function useSalesProgressProducts(period: SalesProgressPeriod, tillId: number | null) {
  const api = useApiClient();
  return useQuery({
    queryKey: ['store-kpi', 'progress', 'products', period, tillId],
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/reports/sales-progress/products', {
          params: { query: { period, ...(tillId === null ? {} : { tillId }) } },
          signal,
        }),
      ),
    ...REFRESH,
  });
}
