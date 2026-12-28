import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { components, paths } from '@tugeel/api-client';
import { useApiClient } from '@/app/api-client-context';
import { unwrap } from '@/lib/problem';

// «Агуулахын борлуулалтын биелэлт» (ADR-0427): read again every two minutes while it is in front.

type Schemas = components['schemas'];
export type WarehouseProgress = Schemas['WarehouseProgress'];
export type WarehouseProgressWarehouse = Schemas['WarehouseProgressWarehouse'];
export type WarehouseProgressCategory = Schemas['WarehouseProgressCategory'];
/** What every row carries: the sales, their compared days and the same days before. */
export type WarehouseProgressFigure = Pick<
  Schemas['WarehouseProgressTotals'],
  'sales' | 'comparable' | 'previous'
>;
export type WarehouseProgressQuery =
  paths['/api/v1/reports/warehouse-progress']['get']['parameters']['query'];

export function useWarehouseProgress(query: WarehouseProgressQuery) {
  const api = useApiClient();
  return useQuery({
    queryKey: ['reports', 'warehouse-progress', query],
    queryFn: async ({ signal }) =>
      unwrap(await api.GET('/api/v1/reports/warehouse-progress', { params: { query }, signal })),
    refetchInterval: 120_000,
    placeholderData: keepPreviousData,
  });
}
