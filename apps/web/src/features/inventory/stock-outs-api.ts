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

// «Тасарсан бараа» at the halls (ADR-0337): their peak hours and restock deadline, ordering what ran
// out, and what no hall ever held. Every write refreshes the report (`['reports', 'stock-outs']`) and the rules.

export type StockOutRules = components['schemas']['StockOutRules'];
export type StockOutPeakWindow = components['schemas']['StockOutPeakWindow'];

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
  };
}
