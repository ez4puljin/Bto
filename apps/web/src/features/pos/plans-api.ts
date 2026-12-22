import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { components } from '@tugeel/api-client';
import type { SalesPlanUnit } from '@tugeel/shared/pos';
import { useApiClient } from '@/app/api-client-context';
import { unwrap } from '@/lib/problem';

// «Борлуулалтын төлөвлөгөө» (ADR-0386): the tills' plans of a month, their chart and how each till
// is planned. A save answers with the whole month, so the page shows it without asking again; the
// open payroll month follows the plan, so its lists are read anew.

type Schemas = components['schemas'];
export type SalesPlanMonth = Schemas['SalesPlanMonth'];
export type SalesPlanPlace = Schemas['SalesPlanPlace'];
export type SalesPlanEntry = Schemas['SalesPlanEntry'];
export type SalesPlanPoint = Schemas['SalesPlanPoint'];
export type SalesPlanRequest = Schemas['SalesPlanRequest'];
export type SalesPlanPlaceRequest = Schemas['SalesPlanPlaceRequest'];

const KEY = ['store-kpi', 'sales-plans'] as const;

export function useSalesPlans(month: string) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...KEY, 'month', month],
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/store-kpi/sales-plans', { params: { query: { month } }, signal }),
      ),
    placeholderData: keepPreviousData,
  });
}

export interface SalesPlanSeriesFilter {
  tillId: number;
  userId: number | null;
  unit: SalesPlanUnit;
  month: string;
}

export function useSalesPlanSeries(filter: SalesPlanSeriesFilter) {
  const api = useApiClient();
  const { tillId, userId, unit, month } = filter;
  return useQuery({
    queryKey: [...KEY, 'series', tillId, userId, unit, month],
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/store-kpi/sales-plans/series', {
          params: { query: { tillId, unit, month, ...(userId === null ? {} : { userId }) } },
          signal,
        }),
      ).points,
    placeholderData: keepPreviousData,
  });
}

export function useSalesPlanMutations() {
  const api = useApiClient();
  const cache = useQueryClient();
  const saved = async (month: SalesPlanMonth) => {
    cache.setQueryData([...KEY, 'month', month.month], month);
    await Promise.all([
      cache.invalidateQueries({ queryKey: [...KEY, 'series'] }),
      cache.invalidateQueries({ queryKey: ['payroll', 'runs'] }),
    ]);
  };
  return {
    save: useMutation({
      mutationFn: async (body: SalesPlanRequest) =>
        unwrap(await api.PUT('/api/v1/store-kpi/sales-plans', { body })),
      onSuccess: saved,
    }),
    savePlaces: useMutation({
      mutationFn: async (input: { month: string; places: SalesPlanPlaceRequest[] }) =>
        unwrap(
          await api.PUT('/api/v1/store-kpi/sales-plans/places', {
            params: { query: { month: input.month } },
            body: { places: input.places },
          }),
        ),
      onSuccess: saved,
    }),
  };
}
