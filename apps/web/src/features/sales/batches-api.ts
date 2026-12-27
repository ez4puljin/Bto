import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type components, idempotencyKey } from '@tugeel/api-client';
import { useApiClient } from '@/app/api-client-context';
import { unwrap } from '@/lib/problem';
import { type PrintFormat, printFormatParam } from '@/lib/print-format';
import { SALES_KEYS } from './pipelines-api';

// «Ачилтаар бэлдэх» (ADR-0280): orders of one stage gathered into a batch, picked per warehouse on
// one A4 sheet and moved over the stages as one card.

type Schemas = components['schemas'];
export type SalesBatch = Schemas['SalesBatch'];
export type BatchWarehouse = Schemas['SalesBatchWarehouse'];
export type BatchProduct = Schemas['SalesBatchProduct'];
export type BatchPickInfo = Schemas['SalesBatchPickInfo'];

const BATCH_KEY = (id: number) => [...SALES_KEYS.all, 'batches', id] as const;

/** `fresh`: read again as the screen opens, whatever an earlier one kept (a sheet to print). */
export function useSalesBatch(id: number | null, options: { fresh?: boolean } = {}) {
  const api = useApiClient();
  return useQuery({
    queryKey: BATCH_KEY(id ?? 0),
    enabled: id !== null && id > 0,
    ...(options.fresh ? { refetchOnMount: 'always' as const } : {}),
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/sales-batches/{id}', {
          params: { path: { id: id ?? 0 } },
          signal,
        }),
      ),
  });
}

/** Several batches as the server has them now, to be printed. */
export function useFreshBatches(ids: readonly number[]) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...SALES_KEYS.all, 'batches', 'print', ids],
    enabled: ids.length > 0,
    gcTime: 0,
    queryFn: ({ signal }) =>
      Promise.all(
        ids.map(async (id) =>
          unwrap(await api.GET('/api/v1/sales-batches/{id}', { params: { path: { id } }, signal })),
        ),
      ),
  });
}

/** The shelves of each warehouse's products (the sheet's «Байршил»), per warehouse, all at once. */
export function useBatchShelves(id: number | null, warehouseIds: readonly number[]) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...BATCH_KEY(id ?? 0), 'shelves', warehouseIds],
    enabled: id !== null && id > 0 && warehouseIds.length > 0,
    queryFn: async ({ signal }) =>
      new Map(
        await Promise.all(
          warehouseIds.map(async (warehouseId): Promise<[number, BatchPickInfo[]]> => [
            warehouseId,
            unwrap(
              await api.GET('/api/v1/sales-batches/{id}/picks/{warehouseId}/info', {
                params: { path: { id: id ?? 0, warehouseId } },
                signal,
              }),
            ),
          ]),
        ),
      ),
  });
}

export function useBatchMutations() {
  const api = useApiClient();
  const queryClient = useQueryClient();
  const done = { onSuccess: () => queryClient.invalidateQueries({ queryKey: SALES_KEYS.all }) };
  return {
    create: useMutation({
      mutationFn: async ({ orderIds, key }: { orderIds: number[]; key: string }) =>
        unwrap(
          await api.POST('/api/v1/sales-batches', {
            params: { header: idempotencyKey(key) },
            body: { orderIds },
          }),
        ),
      ...done,
    }),
    add: useMutation({
      mutationFn: async ({ id, orderIds }: { id: number; orderIds: number[] }) =>
        unwrap(
          await api.POST('/api/v1/sales-batches/{id}/add', {
            params: { path: { id } },
            body: { orderIds },
          }),
        ),
      ...done,
    }),
    remove: useMutation({
      mutationFn: async ({ id, orderId }: { id: number; orderId: number }) =>
        unwrap(
          await api.POST('/api/v1/sales-batches/{id}/remove', {
            params: { path: { id } },
            body: { orderId },
          }),
        ),
      ...done,
    }),
    dissolve: useMutation({
      mutationFn: async (id: number) =>
        unwrap(await api.POST('/api/v1/sales-batches/{id}/dissolve', { params: { path: { id } } })),
      ...done,
    }),
    pick: useMutation({
      mutationFn: async ({
        id,
        warehouseId,
        key,
        lines,
      }: {
        id: number;
        warehouseId: number;
        key: string;
        lines: { lineId: number; qty: string; binId: number }[];
      }) =>
        unwrap(
          await api.POST('/api/v1/sales-batches/{id}/picks/{warehouseId}/pick', {
            params: { path: { id, warehouseId }, header: idempotencyKey(key) },
            body: { lines },
          }),
        ),
      ...done,
    }),
    move: useMutation({
      mutationFn: async ({
        id,
        key,
        stageId,
        fromStageId,
        reason,
      }: {
        id: number;
        key: string;
        stageId: number;
        /** ADR-0399: where this screen shows the batch. */
        fromStageId?: number;
        reason?: string;
      }) =>
        unwrap(
          await api.POST('/api/v1/sales-batches/{id}/move', {
            params: { path: { id }, header: idempotencyKey(key) },
            body: {
              stageId,
              ...(fromStageId ? { fromStageId } : {}),
              ...(reason ? { reason } : {}),
            },
          }),
        ),
      ...done,
    }),
  };
}

/** The batch's A4 sheets, one per warehouse (or the one asked). */
export function batchSheetPath(id: number, format: PrintFormat, warehouseId?: number): string {
  const one = warehouseId ? `&warehouseId=${warehouseId}` : '';
  return `/sales/batches/${id}/print?format=${printFormatParam(format)}${one}`;
}
