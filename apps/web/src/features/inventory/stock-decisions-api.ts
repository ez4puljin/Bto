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

// Who answers for the halls' outages and overstock (ADR-0395). A decision changes the three lists
// it is made from or shown in, and the people's KPIs.

export type StockDecision = components['schemas']['StockDecision'];
export type StockLiablePerson = components['schemas']['StockLiablePerson'];
export type OverstockRow = components['schemas']['OverstockRow'];

const DECISIONS = ['store-kpi', 'stock-decisions'] as const;
const OVERSTOCK = ['reports', 'overstock'] as const;

/** Whoever a decision may charge, with what this month already took off their KPI. */
export function useStockLiablePeople() {
  const api = useApiClient();
  return useQuery({
    queryKey: [...DECISIONS, 'people'],
    queryFn: async ({ signal }) =>
      unwrap(await api.GET('/api/v1/store-kpi/stock-decisions/people', { signal })),
  });
}

export function useStockDecisions(query: { month: string; charged: boolean }) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...DECISIONS, 'month', query],
    placeholderData: keepPreviousData,
    queryFn: async ({ signal }) =>
      unwrap(await api.GET('/api/v1/store-kpi/stock-decisions', { params: { query }, signal })),
  });
}

export function useOverstock(query: { warehouseId?: number; q?: string; decided?: boolean }) {
  const api = useApiClient();
  return useInfiniteQuery({
    queryKey: [...OVERSTOCK, query],
    initialPageParam: 0,
    placeholderData: keepPreviousData,
    queryFn: async ({ pageParam, signal }) =>
      unwrap(
        await api.GET('/api/v1/reports/overstock', {
          params: { query: { ...query, offset: pageParam, limit: 200 } },
          signal,
        }),
      ),
    getNextPageParam: (page) => page.nextOffset ?? undefined,
  });
}

export function useStockDecisionMutations() {
  const api = useApiClient();
  const client = useQueryClient();
  const onSuccess = async () => {
    await Promise.all([
      client.invalidateQueries({ queryKey: DECISIONS }),
      client.invalidateQueries({ queryKey: OVERSTOCK }),
      client.invalidateQueries({ queryKey: ['reports', 'stock-outs'] }),
    ]);
  };
  return {
    decide: useMutation({
      mutationFn: async ({
        key,
        body,
      }: {
        key: string;
        body: components['schemas']['StockDecisionRequest'];
      }) =>
        unwrap(
          await api.POST('/api/v1/store-kpi/stock-decisions', {
            params: { header: idempotencyKey(key) },
            body,
          }),
        ),
      onSuccess,
    }),
    cancel: useMutation({
      mutationFn: async ({ key, id }: { key: string; id: number }) =>
        unwrap(
          await api.POST('/api/v1/store-kpi/stock-decisions/{id}/cancel', {
            params: { path: { id }, header: idempotencyKey(key) },
          }),
        ),
      onSuccess,
    }),
  };
}
