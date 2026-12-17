import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type components, idempotencyKey } from '@tugeel/api-client';
import { useApiClient } from '@/app/api-client-context';
import { unwrap } from '@/lib/problem';

// «Хөдөлгөөн тулгах» (ADR-0375): the hall's check of each transfer order's part per warehouse,
// and the keeper's confirm of a difference. Every write answers the whole part.

type Schemas = components['schemas'];
export type TransferCheckSummary = Schemas['SalesTransferCheckSummary'];
export type TransferCheckDetail = Schemas['SalesTransferCheckDetail'];
export type TransferCheckLine = Schemas['SalesTransferCheckLine'];
export type TransferCheckState = TransferCheckSummary['state'];

const KEY = ['transfer-checks'] as const;

export function useTransferChecks(filter: { day?: string; mine?: boolean }) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...KEY, 'list', filter],
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/sales-transfer-checks', {
          params: { query: { day: filter.day, mine: filter.mine ? true : undefined } },
          signal,
        }),
      ),
    refetchOnWindowFocus: true,
    refetchInterval: 30_000,
  });
}

export function useTransferCheck(orderId: number, warehouseId: number) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...KEY, 'one', orderId, warehouseId],
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/sales-transfer-checks/{orderId}/{warehouseId}', {
          params: { path: { orderId, warehouseId } },
          signal,
        }),
      ),
    refetchOnWindowFocus: true,
    refetchInterval: 30_000,
  });
}

function useWrite<T>(fn: (input: T) => Promise<TransferCheckDetail>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: (detail: TransferCheckDetail) => {
      queryClient.setQueryData([...KEY, 'one', detail.orderId, detail.warehouseId], detail);
      void queryClient.invalidateQueries({ queryKey: [...KEY, 'list'] });
    },
  });
}

interface Part {
  orderId: number;
  warehouseId: number;
}

export function useTransferCheckMutations() {
  const api = useApiClient();
  return {
    counts: useWrite(async (input: Part & { lines: { productId: number; qty: string | null }[] }) =>
      unwrap(
        await api.PUT('/api/v1/sales-transfer-checks/{orderId}/{warehouseId}/counts', {
          params: { path: { orderId: input.orderId, warehouseId: input.warehouseId } },
          body: { lines: input.lines },
        }),
      ),
    ),
    submit: useWrite(async (input: Part & { key: string }) =>
      unwrap(
        await api.POST('/api/v1/sales-transfer-checks/{orderId}/{warehouseId}/submit', {
          params: {
            path: { orderId: input.orderId, warehouseId: input.warehouseId },
            header: idempotencyKey(input.key),
          },
        }),
      ),
    ),
    confirm: useWrite(async (input: Part & { key: string; note: string }) =>
      unwrap(
        await api.POST('/api/v1/sales-transfer-checks/{orderId}/{warehouseId}/confirm', {
          params: {
            path: { orderId: input.orderId, warehouseId: input.warehouseId },
            header: idempotencyKey(input.key),
          },
          body: { note: input.note },
        }),
      ),
    ),
    returnCount: useWrite(async (input: Part & { key: string; reason: string }) =>
      unwrap(
        await api.POST('/api/v1/sales-transfer-checks/{orderId}/{warehouseId}/return', {
          params: {
            path: { orderId: input.orderId, warehouseId: input.warehouseId },
            header: idempotencyKey(input.key),
          },
          body: { reason: input.reason },
        }),
      ),
    ),
  };
}
