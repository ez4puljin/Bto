import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { type components, idempotencyKey } from '@tugeel/api-client';
import type { CustomerReturnFilter } from '@tugeel/shared/finance';
import { useSignedIn } from '../state/session';
import { unwrap } from './problem';

// «Агуулахын буцаалт» (ADR-0351): a wholesale customer's goods back against their sale. The
// accountant records one return for the sale; each warehouse's keeper closes their own part:
// confirms what arrived or marks it not arrived. A keeper is sent only their own warehouses'
// parts. Every write refreshes `['customer-returns']`.

type Schemas = components['schemas'];
export type CustomerReturn = Schemas['CustomerReturn'];
export type CustomerReturnDetail = Schemas['CustomerReturnDetail'];
export type CustomerReturnLine = Schemas['CustomerReturnLine'];
export type CustomerReturnPart = Schemas['CustomerReturnPart'];
export type ReturnableSale = Schemas['ReturnableSale'];
export type { CustomerReturnFilter };

const KEY = ['customer-returns'] as const;
const PAGE = 30;

export function useCustomerReturns(filter: CustomerReturnFilter, keeperError: boolean) {
  const { session } = useSignedIn();
  return useInfiniteQuery({
    queryKey: [...KEY, 'list', filter, keeperError],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam }) =>
      unwrap(
        await session.client.GET('/api/v1/customer-returns', {
          params: {
            query: {
              filter,
              ...(keeperError ? { keeperError: 'true' as const } : {}),
              ...(pageParam ? { cursor: pageParam } : {}),
              limit: PAGE,
            },
          },
        }),
      ),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
  });
}

export function useCustomerReturn(id: number) {
  const { session } = useSignedIn();
  return useQuery({
    queryKey: [...KEY, 'detail', id],
    enabled: id > 0,
    queryFn: async () =>
      unwrap(
        await session.client.GET('/api/v1/customer-returns/{id}', { params: { path: { id } } }),
      ),
  });
}

/** The sale of a typed number: its own or its order's; null asks nothing. */
export function useReturnableSale(number: string | null) {
  const { session } = useSignedIn();
  return useQuery({
    queryKey: [...KEY, 'sale', number],
    enabled: number !== null,
    retry: false,
    queryFn: async () =>
      unwrap(
        await session.client.GET('/api/v1/customer-returns/sale', {
          params: { query: { number: number ?? '' } },
        }),
      ),
  });
}

export function useCustomerReturnWrites() {
  const { session } = useSignedIn();
  const queryClient = useQueryClient();
  const done = () => void queryClient.invalidateQueries({ queryKey: KEY });

  return {
    create: useMutation({
      mutationFn: async (input: { key: string; body: Schemas['CustomerReturnRequest'] }) =>
        unwrap(
          await session.client.POST('/api/v1/customer-returns', {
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
          await session.client.POST(
            '/api/v1/customer-returns/{id}/warehouses/{warehouseId}/confirm',
            {
              params: {
                path: { id: input.id, warehouseId: input.warehouseId },
                header: idempotencyKey(input.key),
              },
              body: { lines: input.lines },
            },
          ),
        ),
      onSuccess: done,
    }),
    notArrived: useMutation({
      mutationFn: async (input: { id: number; warehouseId: number; key: string }) =>
        unwrap(
          await session.client.POST(
            '/api/v1/customer-returns/{id}/warehouses/{warehouseId}/not-arrived',
            {
              params: {
                path: { id: input.id, warehouseId: input.warehouseId },
                header: idempotencyKey(input.key),
              },
            },
          ),
        ),
      onSuccess: done,
    }),
    cancel: useMutation({
      mutationFn: async (id: number) =>
        unwrap(
          await session.client.POST('/api/v1/customer-returns/{id}/cancel', {
            params: { path: { id } },
          }),
        ),
      onSuccess: done,
    }),
  };
}
