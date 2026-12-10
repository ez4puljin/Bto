import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { type components, idempotencyKey } from '@tugeel/api-client';
import { useSignedIn } from '../state/session';
import { unwrap } from './problem';

// «Нийлүүлэгчийн буцаалт» (ADR-0328): a supplier return filled by several people, each from the
// location set in the menu's settings, and approved by the accountant or the floor organiser.
// Every write refreshes `['supplier-returns']`.

type Schemas = components['schemas'];
export type SupplierReturnDetail = Schemas['SupplierReturnDetail'];
export type SupplierReturnLine = Schemas['SupplierReturnLine'];
export type SupplierReturnSummary = Schemas['SupplierReturnSummary'];
export type SupplierReturnContext = Schemas['SupplierReturnContext'];
export type SupplierReturnFilter = 'OPEN' | 'POSTED' | 'ALL';

const KEY = ['supplier-returns'] as const;
const PAGE = 30;

export function useSupplierReturnContext() {
  const { session } = useSignedIn();
  return useQuery({
    queryKey: [...KEY, 'context'],
    queryFn: async () => unwrap(await session.client.GET('/api/v1/supplier-returns/context')),
  });
}

export function useSupplierReturns(filter: SupplierReturnFilter) {
  const { session } = useSignedIn();
  return useInfiniteQuery({
    queryKey: [...KEY, 'list', filter],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam }) =>
      unwrap(
        await session.client.GET('/api/v1/supplier-returns', {
          params: { query: { filter, ...(pageParam ? { cursor: pageParam } : {}), limit: PAGE } },
        }),
      ),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
  });
}

export function useSupplierReturn(id: number) {
  const { session } = useSignedIn();
  return useQuery({
    queryKey: [...KEY, 'detail', id],
    enabled: id > 0,
    queryFn: async () =>
      unwrap(
        await session.client.GET('/api/v1/supplier-returns/{id}', {
          params: { path: { id } },
        }),
      ),
  });
}

/** The supplier's last receipt price of one `productUnitId`; null: never received from them. */
export function useSupplierReturnPrice(id: number, productUnitId: number | null) {
  const { session } = useSignedIn();
  return useQuery({
    queryKey: [...KEY, 'price', id, productUnitId],
    enabled: id > 0 && productUnitId !== null,
    queryFn: async () =>
      unwrap(
        await session.client.GET('/api/v1/supplier-returns/{id}/price', {
          params: { path: { id }, query: { productUnitId: productUnitId ?? 0 } },
        }),
      ),
  });
}

export function useSupplierReturnWrites() {
  const { session } = useSignedIn();
  const queryClient = useQueryClient();
  const done = () => void queryClient.invalidateQueries({ queryKey: KEY });
  const path = (id: number) => ({ params: { path: { id } } });

  return {
    setLocation: useMutation({
      mutationFn: async (warehouseId: number) =>
        unwrap(
          await session.client.PUT('/api/v1/supplier-returns/location', { body: { warehouseId } }),
        ),
      onSuccess: done,
    }),
    create: useMutation({
      mutationFn: async (input: { key: string; supplierId: number; note: string | null }) =>
        unwrap(
          await session.client.POST('/api/v1/supplier-returns', {
            params: { header: idempotencyKey(input.key) },
            body: { supplierId: input.supplierId, note: input.note },
          }),
        ),
      onSuccess: done,
    }),
    update: useMutation({
      mutationFn: async (input: { id: number; note: string | null }) =>
        unwrap(
          await session.client.PATCH('/api/v1/supplier-returns/{id}', {
            ...path(input.id),
            body: { note: input.note },
          }),
        ),
      onSuccess: done,
    }),
    addLine: useMutation({
      mutationFn: async (input: { id: number; productUnitId: number; enteredQty: string }) =>
        unwrap(
          await session.client.POST('/api/v1/supplier-returns/{id}/lines', {
            ...path(input.id),
            body: { productUnitId: input.productUnitId, enteredQty: input.enteredQty },
          }),
        ),
      onSuccess: done,
    }),
    updateLine: useMutation({
      mutationFn: async (input: {
        lineId: number;
        enteredQty: string;
        /** Only the approver sends a price; left out, the line keeps its own. */
        unitPrice?: string | null;
      }) =>
        unwrap(
          await session.client.PATCH('/api/v1/supplier-returns/lines/{lineId}', {
            params: { path: { lineId: input.lineId } },
            body: {
              enteredQty: input.enteredQty,
              ...(input.unitPrice === undefined ? {} : { unitPrice: input.unitPrice }),
            },
          }),
        ),
      onSuccess: done,
    }),
    removeLine: useMutation({
      mutationFn: async (lineId: number) =>
        unwrap(
          await session.client.DELETE('/api/v1/supplier-returns/lines/{lineId}', {
            params: { path: { lineId } },
          }),
        ),
      onSuccess: done,
    }),
    approve: useMutation({
      mutationFn: async (input: { id: number; key: string }) =>
        unwrap(
          await session.client.POST('/api/v1/supplier-returns/{id}/approve', {
            params: { path: { id: input.id }, header: idempotencyKey(input.key) },
          }),
        ),
      onSuccess: done,
    }),
    cancel: useMutation({
      mutationFn: async (id: number) =>
        unwrap(await session.client.POST('/api/v1/supplier-returns/{id}/cancel', path(id))),
      onSuccess: done,
    }),
  };
}
