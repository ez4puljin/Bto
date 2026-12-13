import { type components, idempotencyKey } from '@tugeel/api-client';
import type { CustomerReturnFilter } from '@tugeel/shared/finance';
import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { useApiClient } from '@/app/api-client-context';
import { unwrap } from '@/lib/problem';

// «Агуулах → Агуулахын буцаалт» (ADR-0351): a wholesale customer's goods back against their sale.
// The accountant records one return for the sale; each warehouse's keeper closes their own part
// (confirms what arrived, or marks it not arrived). Every write refreshes `['customer-returns']`;
// a closed part also the stock and the finance lists.

type Schemas = components['schemas'];
export type CustomerReturn = Schemas['CustomerReturn'];
export type CustomerReturnDetail = Schemas['CustomerReturnDetail'];
export type CustomerReturnLine = Schemas['CustomerReturnLine'];
export type CustomerReturnPart = Schemas['CustomerReturnPart'];
export type ReturnableSale = Schemas['ReturnableSale'];
export type ReturnableSaleSummary = Schemas['ReturnableSaleSummary'];
export type CustomerReturnStatus = CustomerReturn['status'];
export type { CustomerReturnFilter };

const KEY = ['customer-returns'] as const;

export function useCustomerReturns(filter: CustomerReturnFilter, keeperError: boolean) {
  const api = useApiClient();
  return useInfiniteQuery({
    queryKey: [...KEY, 'list', filter, keeperError],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) =>
      unwrap(
        await api.GET('/api/v1/customer-returns', {
          params: {
            query: {
              filter,
              ...(keeperError ? { keeperError: 'true' as const } : {}),
              ...(pageParam ? { cursor: pageParam } : {}),
              limit: 50,
            },
          },
          signal,
        }),
      ),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
  });
}

export function useCustomerReturn(id: number) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...KEY, 'detail', id],
    enabled: id > 0,
    queryFn: async ({ signal }) =>
      unwrap(await api.GET('/api/v1/customer-returns/{id}', { params: { path: { id } }, signal })),
  });
}

/** The sale of a typed number (its own or its order's) or of a chosen id; null asks nothing. */
export function useReturnableSale(wanted: { number: string } | { invoiceId: number } | null) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...KEY, 'sale', wanted],
    enabled: wanted !== null,
    retry: false,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/customer-returns/sale', {
          params: { query: wanted ?? {} },
          signal,
        }),
      ),
  });
}

/** A customer's latest sales still inside the return window. */
export function useReturnableSales(customerId: number | null) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...KEY, 'sales', customerId],
    enabled: customerId !== null,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/customer-returns/sales', {
          params: { query: { customerId: customerId ?? 0 } },
          signal,
        }),
      ),
  });
}

export function useCustomerReturnMutations() {
  const api = useApiClient();
  const queryClient = useQueryClient();
  const done = () => queryClient.invalidateQueries({ queryKey: KEY });
  // A closed part moves stock, and the last one the customer's receivable.
  const closed = () =>
    Promise.all([
      done(),
      queryClient.invalidateQueries({ queryKey: ['inventory'] }),
      queryClient.invalidateQueries({ queryKey: ['finance'] }),
    ]);

  return {
    create: useMutation({
      mutationFn: async (input: { key: string; body: Schemas['CustomerReturnRequest'] }) =>
        unwrap(
          await api.POST('/api/v1/customer-returns', {
            params: { header: idempotencyKey(input.key) },
            body: input.body,
          }),
        ),
      onSuccess: done,
    }),
    confirm: useMutation({
      mutationFn: async (input: {
        id: number;
        warehouseId: number;
        key: string;
        lines: Schemas['CustomerReturnReceivedLine'][];
      }) =>
        unwrap(
          await api.POST('/api/v1/customer-returns/{id}/warehouses/{warehouseId}/confirm', {
            params: {
              path: { id: input.id, warehouseId: input.warehouseId },
              header: idempotencyKey(input.key),
            },
            body: { lines: input.lines },
          }),
        ),
      onSuccess: closed,
    }),
    notArrived: useMutation({
      mutationFn: async (input: { id: number; warehouseId: number; key: string }) =>
        unwrap(
          await api.POST('/api/v1/customer-returns/{id}/warehouses/{warehouseId}/not-arrived', {
            params: {
              path: { id: input.id, warehouseId: input.warehouseId },
              header: idempotencyKey(input.key),
            },
          }),
        ),
      onSuccess: closed,
    }),
    cancel: useMutation({
      mutationFn: async (id: number) =>
        unwrap(
          await api.POST('/api/v1/customer-returns/{id}/cancel', { params: { path: { id } } }),
        ),
      onSuccess: done,
    }),
  };
}
