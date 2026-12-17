import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { components } from '@tugeel/api-client';
import { useSignedIn } from '../state/session';
import { unwrap } from './problem';

// «Хөдөлгөөн тулгах» (ADR-0375): the hall's seller checks each transfer order's part per
// warehouse by scan; the warehouse's keeper confirms a difference or sends it back.

type Schemas = components['schemas'];
export type TransferCheckSummary = Schemas['SalesTransferCheckSummary'];
export type TransferCheckDetail = Schemas['SalesTransferCheckDetail'];
export type TransferCheckLine = Schemas['SalesTransferCheckLine'];

const KEY = ['transfer-checks'] as const;

/** Today's parts and every open one of my halls and warehouses. */
export function useTransferChecks() {
  const { session } = useSignedIn();
  return useQuery({
    queryKey: [...KEY, 'list'],
    queryFn: async () =>
      unwrap(await session.client.GET('/api/v1/sales-transfer-checks', { params: { query: {} } })),
    refetchInterval: 30_000,
  });
}

export function useTransferCheck(orderId: number, warehouseId: number) {
  const { session } = useSignedIn();
  return useQuery({
    queryKey: [...KEY, 'one', orderId, warehouseId],
    queryFn: async () =>
      unwrap(
        await session.client.GET('/api/v1/sales-transfer-checks/{orderId}/{warehouseId}', {
          params: { path: { orderId, warehouseId } },
        }),
      ),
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
    // Moved on meanwhile (the keeper confirmed, someone else counted): read it again.
    onError: () => void queryClient.invalidateQueries({ queryKey: KEY }),
  });
}

interface Part {
  orderId: number;
  warehouseId: number;
}

export function useTransferCheckMutations() {
  const { session } = useSignedIn();
  const path = (part: Part) => ({ orderId: part.orderId, warehouseId: part.warehouseId });
  return {
    counts: useWrite(async (input: Part & { lines: { productId: number; qty: string | null }[] }) =>
      unwrap(
        await session.client.PUT('/api/v1/sales-transfer-checks/{orderId}/{warehouseId}/counts', {
          params: { path: path(input) },
          body: { lines: input.lines },
        }),
      ),
    ),
    submit: useWrite(async (input: Part & { key: string }) =>
      unwrap(
        await session.client.POST('/api/v1/sales-transfer-checks/{orderId}/{warehouseId}/submit', {
          params: { path: path(input), header: { 'Idempotency-Key': input.key } },
        }),
      ),
    ),
    confirm: useWrite(async (input: Part & { key: string; note: string }) =>
      unwrap(
        await session.client.POST('/api/v1/sales-transfer-checks/{orderId}/{warehouseId}/confirm', {
          params: { path: path(input), header: { 'Idempotency-Key': input.key } },
          body: { note: input.note },
        }),
      ),
    ),
    returnCount: useWrite(async (input: Part & { key: string; reason: string }) =>
      unwrap(
        await session.client.POST('/api/v1/sales-transfer-checks/{orderId}/{warehouseId}/return', {
          params: { path: path(input), header: { 'Idempotency-Key': input.key } },
          body: { reason: input.reason },
        }),
      ),
    ),
  };
}
