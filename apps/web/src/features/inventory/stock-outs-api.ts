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

// «Тасарсан бараа» at the halls (ADR-0337): their peak hours and restock deadline, and the outages
// charged to staff. Every write refreshes the report (`['reports', 'stock-outs']`) and the rules.

export type StockOutRules = components['schemas']['StockOutRules'];
export type StockOutPeakWindow = components['schemas']['StockOutPeakWindow'];
export type StockOutCharges = components['schemas']['StockOutCharges'];

const RULES = ['pos', 'stock-out-rules'] as const;

export function useStockOutRules(enabled = true) {
  const api = useApiClient();
  return useQuery({
    queryKey: RULES,
    enabled,
    queryFn: async ({ signal }) =>
      unwrap(await api.GET('/api/v1/pos/stock-outs/rules', { signal })),
  });
}

export function useStockOutStaff(enabled: boolean) {
  const api = useApiClient();
  return useQuery({
    queryKey: ['pos', 'stock-out-staff'],
    enabled,
    staleTime: 5 * 60_000,
    queryFn: async ({ signal }) =>
      unwrap(await api.GET('/api/v1/pos/stock-outs/staff', { signal })),
  });
}

export function useStockOutCharges(
  query: {
    days: 7 | 30 | 90;
    warehouseId?: number;
    userId?: number;
    q?: string;
  },
  enabled: boolean,
) {
  const api = useApiClient();
  return useQuery({
    queryKey: ['reports', 'stock-outs', 'charges', query],
    enabled,
    placeholderData: keepPreviousData,
    queryFn: async ({ signal }) =>
      unwrap(await api.GET('/api/v1/reports/stock-outs/charges', { params: { query }, signal })),
  });
}

export type HallUnsentRow = components['schemas']['HallUnsentRow'];

/** «Заалд гараагүй» (ADR-0390): in stock at home, never held by a hall. */
export function useHallUnsent(query: {
  warehouseId?: number;
  q?: string;
  opening?: boolean;
  hidden?: boolean;
}) {
  const api = useApiClient();
  return useInfiniteQuery({
    queryKey: ['reports', 'stock-outs', 'unsent', query],
    initialPageParam: 0,
    placeholderData: keepPreviousData,
    queryFn: async ({ pageParam, signal }) =>
      unwrap(
        await api.GET('/api/v1/reports/stock-outs/unsent', {
          params: { query: { ...query, offset: pageParam, limit: 200 } },
          signal,
        }),
      ),
    getNextPageParam: (page) => page.nextOffset ?? undefined,
  });
}

export function useStockOutMutations() {
  const api = useApiClient();
  const client = useQueryClient();
  const done = async () => {
    await Promise.all([
      client.invalidateQueries({ queryKey: ['reports', 'stock-outs'] }),
      client.invalidateQueries({ queryKey: RULES }),
    ]);
  };
  return {
    setRules: useMutation({
      mutationFn: async ({
        warehouseId,
        body,
      }: {
        warehouseId: number;
        body: components['schemas']['StockOutRulesRequest'];
      }) =>
        unwrap(
          await api.PUT('/api/v1/pos/stock-outs/rules/{warehouseId}', {
            params: { path: { warehouseId } },
            body,
          }),
        ),
      onSuccess: done,
    }),
    charge: useMutation({
      mutationFn: async ({
        key,
        body,
      }: {
        key: string;
        body: components['schemas']['StockOutChargeRequest'];
      }) =>
        unwrap(
          await api.POST('/api/v1/pos/stock-outs/charges', {
            params: { header: idempotencyKey(key) },
            body,
          }),
        ),
      onSuccess: done,
    }),
    order: useMutation({
      mutationFn: async ({
        key,
        body,
      }: {
        key: string;
        body: components['schemas']['StockOutOrderRequest'];
      }) =>
        unwrap(
          await api.POST('/api/v1/pos/stock-outs/orders', {
            params: { header: idempotencyKey(key) },
            body,
          }),
        ),
      onSuccess: done,
    }),
    hallSkips: useMutation({
      mutationFn: async ({
        key,
        body,
      }: {
        key: string;
        body: components['schemas']['HallSkipsRequest'];
      }) =>
        unwrap(
          await api.POST('/api/v1/pos/stock-outs/hall-skips', {
            params: { header: idempotencyKey(key) },
            body,
          }),
        ),
      onSuccess: done,
    }),
    cancel: useMutation({
      mutationFn: async ({ key, id }: { key: string; id: number }) =>
        unwrap(
          await api.POST('/api/v1/pos/stock-outs/charges/{id}/cancel', {
            params: { path: { id }, header: idempotencyKey(key) },
          }),
        ),
      onSuccess: done,
    }),
  };
}
