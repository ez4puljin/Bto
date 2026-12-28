import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import type { PrintKind } from '@tugeel/shared/sales';
import { type components, idempotencyKey } from '@tugeel/api-client';
import { useCallback } from 'react';
import { useApiClient } from '@/app/api-client-context';
import type { ApiClient } from '@/lib/api';
import { problemFromError, unwrap } from '@/lib/problem';

type Schemas = components['schemas'];
export type SalesOrder = Schemas['SalesOrderDetail'];
export type SalesOrderLine = Schemas['SalesOrderLine'];
export type SalesOrderSummary = Schemas['SalesOrderSummary'];
export type SalesOrderRequest = Schemas['SalesOrderRequest'];
export type SalesOrderLineEditRequest = Schemas['SalesOrderLineEditRequest'];
export type SalesOrderRehomeRequest = Schemas['SalesOrderRehomeRequest'];
export type SalesOrderPartyRequest = Schemas['SalesOrderPartyRequest'];
export type SalesOrderPriorityRequest = Schemas['SalesOrderPriorityRequest'];
export type SalesOrderExcludedLine = Schemas['SalesOrderExcludedLine'];
export type ProductOrderInfo = Schemas['SalesOrderProductInfo'];
export type OrderStatus = SalesOrder['status'];

export interface SalesOrderFilter {
  status?: OrderStatus;
  q?: string;
}

const KEYS = {
  orders: ['sales', 'orders'] as const,
  productInfo: ['sales', 'product-info'] as const,
};

export function useSalesOrders(filter: SalesOrderFilter) {
  const api = useApiClient();
  return useInfiniteQuery({
    queryKey: [...KEYS.orders, 'list', filter],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) =>
      unwrap(
        await api.GET('/api/v1/sales-orders', {
          params: {
            query: {
              status: filter.status,
              q: filter.q || undefined,
              cursor: pageParam,
              limit: 50,
            },
          },
          signal,
        }),
      ),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
  });
}

const orderQuery = (api: ApiClient, id: number) => ({
  queryKey: [...KEYS.orders, id],
  queryFn: async ({ signal }: { signal: AbortSignal }) =>
    unwrap(await api.GET('/api/v1/sales-orders/{id}', { params: { path: { id } }, signal })),
});

/** One order as the user sees it. */
export function useSalesOrder(id: number, options: { enabled?: boolean } = {}) {
  const api = useApiClient();
  return useQuery({
    ...orderQuery(api, id),
    enabled: options.enabled ?? true,
    // The open panel follows the other warehouses' picking and the office's edits.
    refetchInterval: 15_000,
    refetchOnWindowFocus: true,
  });
}

/** One order for a paper: a sales document has every warehouse's goods (ADR-0415). */
export function useSalesOrderPaper(id: number, kind: PrintKind, options: { enabled: boolean }) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...KEYS.orders, id, 'paper', kind],
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/sales-orders/{id}', {
          params: { path: { id }, query: { kind } },
          signal,
        }),
      ),
    enabled: options.enabled,
  });
}

/** Reads orders ahead (ADR-0404): the one the user is about to step to opens at once. */
export function usePrefetchOrders() {
  const api = useApiClient();
  const queryClient = useQueryClient();
  return useCallback(
    (ids: readonly number[]) => {
      for (const id of ids) void queryClient.prefetchQuery(orderQuery(api, id));
    },
    [api, queryClient],
  );
}

/**
 * An order's sales document again at the quantities prepared for it now (ADR-0313): asked once
 * per printed page (the server notes every reprint), never refetched.
 */
export function useSalesOrderReprint(id: number, options: { enabled?: boolean } = {}) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...KEYS.orders, id, 'reprint'],
    enabled: options.enabled ?? true,
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    queryFn: async () =>
      unwrap(await api.POST('/api/v1/sales-orders/{id}/reprint', { params: { path: { id } } })),
  });
}

/** Home warehouse, whether it may be sold and the stock available there, per product. */
export function useProductOrderInfo(productIds: readonly number[]) {
  const api = useApiClient();
  const ids = [...new Set(productIds)].sort((a, b) => a - b);
  return useQuery({
    queryKey: [...KEYS.productInfo, ids],
    enabled: ids.length > 0,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/sales-orders/product-info', {
          params: { query: { productIds: ids.join(',') } },
          signal,
        }),
      ),
  });
}

/**
 * Urgent and the promised time (ADR-0409), from a card, the overview or the open order. Apart from
 * the others: every card of a board holds it.
 */
export function useOrderPriority() {
  const api = useApiClient();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, body }: { id: number; body: SalesOrderPriorityRequest }) =>
      unwrap(
        await api.PATCH('/api/v1/sales-orders/{id}/priority', { params: { path: { id } }, body }),
      ),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['sales'] }),
  });
}

export function useSalesOrderMutations() {
  const api = useApiClient();
  const queryClient = useQueryClient();
  // Every sales read: the order, the board's cards and totals, the lists (ADR-0059: edited in the panel).
  const changed = () => queryClient.invalidateQueries({ queryKey: ['sales'] });
  return {
    create: useMutation({
      mutationFn: async ({ key, body }: { key: string; body: SalesOrderRequest }) =>
        unwrap(
          await api.POST('/api/v1/sales-orders', { params: { header: idempotencyKey(key) }, body }),
        ),
      onSuccess: () => changed(),
    }),
    update: useMutation({
      mutationFn: async ({ id, body }: { id: number; body: SalesOrderRequest }) =>
        unwrap(await api.PUT('/api/v1/sales-orders/{id}', { params: { path: { id } }, body })),
      onSuccess: () => changed(),
      // A save over a newer change (ORDER_CHANGED, ADR-0130): the order is read again under the
      // edits still typed, so the next save carries the fresh updatedAt.
      onError: (error) => {
        if (problemFromError(error)?.code === 'ORDER_CHANGED') void changed();
      },
    }),
    /** The board's «Засвар» (ADR-0175): lines changed in place; a newer change reads again. */
    editLines: useMutation({
      mutationFn: async ({ id, body }: { id: number; body: SalesOrderLineEditRequest }) =>
        unwrap(
          await api.PATCH('/api/v1/sales-orders/{id}/lines', { params: { path: { id } }, body }),
        ),
      onSuccess: () => changed(),
      onError: (error) => {
        if (problemFromError(error)?.code === 'ORDER_CHANGED') void changed();
      },
    }),
    /** «Шинэ байршлаас бэлдэх» (ADR-0357): lines to their product's new home; a newer change reads again. */
    rehome: useMutation({
      mutationFn: async ({ id, body }: { id: number; body: SalesOrderRehomeRequest }) =>
        unwrap(
          await api.POST('/api/v1/sales-orders/{id}/rehome', { params: { path: { id } }, body }),
        ),
      onSuccess: () => changed(),
      onError: (error) => {
        if (problemFromError(error)?.code === 'ORDER_CHANGED') void changed();
      },
    }),
    /** The accountant's customer and payment method (ADR-0180); a newer change reads again. */
    changeParty: useMutation({
      mutationFn: async ({ id, body }: { id: number; body: SalesOrderPartyRequest }) =>
        unwrap(
          await api.PATCH('/api/v1/sales-orders/{id}/party', { params: { path: { id } }, body }),
        ),
      onSuccess: () => changed(),
      onError: (error) => {
        if (problemFromError(error)?.code === 'ORDER_CHANGED') void changed();
      },
    }),
    submit: useMutation({
      mutationFn: async ({ id, key }: { id: number; key: string }) =>
        unwrap(
          await api.POST('/api/v1/sales-orders/{id}/submit', {
            params: { path: { id }, header: idempotencyKey(key) },
          }),
        ),
      onSuccess: () => changed(),
    }),
    cancel: useMutation({
      mutationFn: async ({ id, key, reason }: { id: number; key: string; reason: string }) =>
        unwrap(
          await api.POST('/api/v1/sales-orders/{id}/cancel', {
            params: { path: { id }, header: idempotencyKey(key) },
            body: { reason },
          }),
        ),
      onSuccess: () => changed(),
    }),
  };
}
