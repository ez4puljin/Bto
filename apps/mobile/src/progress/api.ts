import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { components } from '@tugeel/api-client';
import type { SalesProgressPeriod } from '@tugeel/shared/pos';
import { unwrap } from '../api/problem';
import { useSignedIn } from '../state/session';

// «Борлуулалтын биелэлт» (ADR-0394): the halls' plans, the tills' sales and the goods in demand.

export type SalesProgress = components['schemas']['SalesProgress'];
export type SalesProgressPlace = components['schemas']['SalesProgressPlace'];
export type SalesProgressEntry = components['schemas']['SalesProgressEntry'];
export type SalesProgressProduct = components['schemas']['SalesProgressProduct'];

const KEY = ['sales-progress'] as const;
const LIVE = {
  staleTime: 60_000,
  refetchInterval: 120_000,
  refetchOnMount: true,
  placeholderData: keepPreviousData,
} as const;

/** Whether a till's plan concerns this person; it changes with their position, so rarely. */
export function useProgressStatus() {
  const { session } = useSignedIn();
  return useQuery({
    queryKey: [...KEY, 'status'],
    queryFn: async () => unwrap(await session.client.GET('/api/v1/reports/sales-progress/status')),
    staleTime: 30 * 60_000,
  });
}

export function useSalesProgress(period: SalesProgressPeriod) {
  const { session } = useSignedIn();
  return useQuery({
    queryKey: [...KEY, 'view', period],
    queryFn: async () =>
      unwrap(
        await session.client.GET('/api/v1/reports/sales-progress', {
          params: { query: { period } },
        }),
      ),
    ...LIVE,
  });
}

export function useSalesProgressProducts(period: SalesProgressPeriod, tillId: number | null) {
  const { session } = useSignedIn();
  return useQuery({
    queryKey: [...KEY, 'products', period, tillId],
    queryFn: async () =>
      unwrap(
        await session.client.GET('/api/v1/reports/sales-progress/products', {
          params: { query: { period, ...(tillId === null ? {} : { tillId }) } },
        }),
      ),
    ...LIVE,
  });
}
