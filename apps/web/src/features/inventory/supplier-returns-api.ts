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

// «Нийлүүлэгчийн буцаалт» (ADR-0328): supplier returns recorded by several people, each from their
// own location, and approved by the accountant or the floor organiser. Every write refreshes
// `['supplier-returns']`; an approval also the stock and the issues.

type Schemas = components['schemas'];
type IssueRevise = Schemas['IssueReviseRequest'];
export type SupplierReturnDetail = Schemas['SupplierReturnDetail'];
export type SupplierReturnLine = Schemas['SupplierReturnLine'];
export type SupplierReturnSummary = Schemas['SupplierReturnSummary'];
export type SupplierReturnContext = Schemas['SupplierReturnContext'];
export type SupplierReturnFilter = 'OPEN' | 'POSTED' | 'ALL';

const KEY = ['supplier-returns'] as const;

export function useSupplierReturnContext(enabled = true) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...KEY, 'context'],
    enabled,
    queryFn: async ({ signal }) =>
      unwrap(await api.GET('/api/v1/supplier-returns/context', { signal })),
  });
}

export function useSupplierReturns(filter: SupplierReturnFilter) {
  const api = useApiClient();
  return useInfiniteQuery({
    queryKey: [...KEY, 'list', filter],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) =>
      unwrap(
        await api.GET('/api/v1/supplier-returns', {
          params: { query: { filter, ...(pageParam ? { cursor: pageParam } : {}), limit: 50 } },
          signal,
        }),
      ),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
  });
}

export function useSupplierReturn(id: number) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...KEY, 'detail', id],
    enabled: id > 0,
    queryFn: async ({ signal }) =>
      unwrap(await api.GET('/api/v1/supplier-returns/{id}', { params: { path: { id } }, signal })),
  });
}

/** The supplier's last receipt price of one `productUnitId` (null: never received from them). */
export function useSupplierReturnPrice(id: number, productUnitId: number | null) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...KEY, 'price', id, productUnitId],
    enabled: id > 0 && productUnitId !== null,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/supplier-returns/{id}/price', {
          params: { path: { id }, query: { productUnitId: productUnitId ?? 0 } },
          signal,
        }),
      ),
  });
}

export function useSupplierReturnMutations() {
  const api = useApiClient();
  const queryClient = useQueryClient();
  const done = () => queryClient.invalidateQueries({ queryKey: KEY });
  const path = (id: number) => ({ params: { path: { id } } });

  return {
    setLocation: useMutation({
      mutationFn: async (warehouseId: number) =>
        unwrap(await api.PUT('/api/v1/supplier-returns/location', { body: { warehouseId } })),
      onSuccess: done,
    }),
    create: useMutation({
      mutationFn: async (input: { key: string; supplierId: number; note: string | null }) =>
        unwrap(
          await api.POST('/api/v1/supplier-returns', {
            params: { header: idempotencyKey(input.key) },
            body: { supplierId: input.supplierId, note: input.note },
          }),
        ),
      onSuccess: done,
    }),
    update: useMutation({
      mutationFn: async (input: { id: number; body: Schemas['SupplierReturnUpdateRequest'] }) =>
        unwrap(
          await api.PATCH('/api/v1/supplier-returns/{id}', { ...path(input.id), body: input.body }),
        ),
      onSuccess: done,
    }),
    addLine: useMutation({
      mutationFn: async (input: { id: number; productUnitId: number; enteredQty: string }) =>
        unwrap(
          await api.POST('/api/v1/supplier-returns/{id}/lines', {
            ...path(input.id),
            body: { productUnitId: input.productUnitId, enteredQty: input.enteredQty },
          }),
        ),
      onSuccess: done,
    }),
    updateLine: useMutation({
      mutationFn: async (input: {
        lineId: number;
        body: Schemas['SupplierReturnLineUpdateRequest'];
      }) =>
        unwrap(
          await api.PATCH('/api/v1/supplier-returns/lines/{lineId}', {
            params: { path: { lineId: input.lineId } },
            body: input.body,
          }),
        ),
      onSuccess: done,
    }),
    removeLine: useMutation({
      mutationFn: async (lineId: number) =>
        unwrap(
          await api.DELETE('/api/v1/supplier-returns/lines/{lineId}', {
            params: { path: { lineId } },
          }),
        ),
      onSuccess: done,
    }),
    approve: useMutation({
      mutationFn: async (input: { id: number; key: string }) =>
        unwrap(
          await api.POST('/api/v1/supplier-returns/{id}/approve', {
            params: { path: { id: input.id }, header: idempotencyKey(input.key) },
          }),
        ),
      onSuccess: () =>
        Promise.all([
          done(),
          queryClient.invalidateQueries({ queryKey: ['inventory'] }),
          queryClient.invalidateQueries({ queryKey: ['issues'] }),
        ]),
    }),
    /** ADR-0335: the approver edits an approved return in place. */
    revise: useMutation({
      mutationFn: async (input: { id: number; key: string; body: IssueRevise }) =>
        unwrap(
          await api.POST('/api/v1/supplier-returns/{id}/revise', {
            params: { path: { id: input.id }, header: idempotencyKey(input.key) },
            body: input.body,
          }),
        ),
      onSuccess: () =>
        Promise.all([
          done(),
          queryClient.invalidateQueries({ queryKey: ['inventory'] }),
          queryClient.invalidateQueries({ queryKey: ['issues'] }),
        ]),
    }),
    cancel: useMutation({
      mutationFn: async (id: number) =>
        unwrap(await api.POST('/api/v1/supplier-returns/{id}/cancel', path(id))),
      onSuccess: done,
    }),
  };
}
