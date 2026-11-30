import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type components, idempotencyKey } from '@tugeel/api-client';
import { useApiClient } from '@/app/api-client-context';
import { unwrap } from '@/lib/problem';

type Schemas = components['schemas'];
export type PlanMonth = Schemas['PurchasePlanMonth'];
export type PlanRow = Schemas['PurchasePlanRow'];
export type PlanFigures = Schemas['PurchasePlanFigures'];

const PLAN_KEY = ['procurement', 'plans'] as const;

/**
 * «Худалдан авалтын төлөвлөгөө» of a month (ADR-0259): every supplier with a plan or a purchase,
 * or one supplier's row alone (the reorder window's line). Price readers only (`enabled`).
 */
export function usePurchasePlanMonth(
  filter: { month?: string; supplierId?: number },
  enabled = true,
) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...PLAN_KEY, filter],
    enabled,
    placeholderData: keepPreviousData,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/procurement/plans', {
          params: { query: filter },
          signal,
        }),
      ),
  });
}

export function usePurchasePlanMutations() {
  const api = useApiClient();
  const queryClient = useQueryClient();
  const refresh = () => queryClient.invalidateQueries({ queryKey: PLAN_KEY });
  return {
    set: useMutation({
      mutationFn: async ({
        month,
        supplierId,
        amount,
      }: {
        month: string;
        supplierId: number;
        amount: string | null;
      }) =>
        unwrap(
          await api.PUT('/api/v1/procurement/plans/{month}/suppliers/{supplierId}', {
            params: { path: { month, supplierId } },
            body: { amount },
          }),
        ),
      onSuccess: refresh,
    }),
    /** A supplier's smallest order, any month (ADR-0266); `null` removes it. */
    setMinOrder: useMutation({
      mutationFn: async ({ supplierId, amount }: { supplierId: number; amount: string | null }) =>
        unwrap(
          await api.PUT('/api/v1/procurement/plans/suppliers/{supplierId}/min-order', {
            params: { path: { supplierId } },
            body: { amount },
          }),
        ),
      onSuccess: refresh,
    }),
    copyPrevious: useMutation({
      mutationFn: async ({ month, key }: { month: string; key: string }) =>
        unwrap(
          await api.POST('/api/v1/procurement/plans/{month}/copy-previous', {
            params: { path: { month }, header: idempotencyKey(key) },
          }),
        ),
      onSuccess: refresh,
    }),
  };
}
