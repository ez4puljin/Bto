import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { idempotencyKey } from '@tugeel/api-client';
import type {
  ExpiryExceptionView,
  ExpiryChannel,
  ExpiryCommerceView,
  ExpiryMarkdownListRow,
  ExpiryMarkdownState,
  ExpiryReceiptSource,
} from '@tugeel/shared/expiry';
import { useApiClient } from '@/app/api-client-context';
import { unwrap } from '@/lib/problem';
import { EXPIRY_ENTRY_REFRESH } from './entry-refresh';

export interface ExpiryPriceContext {
  warehouseId: number;
  channel: ExpiryChannel;
  contextId: number;
  name: string;
  unitPrice: string | null;
  netUnitPrice: string | null;
}
export interface MarkdownInput {
  expectedVersion: number;
  expectedSourceVersion: number;
  expectedCostingVersion?: number;
  expectedLiabilityFingerprint: string;
  receiptLineId?: number;
  qtyBase: string;
  warehouseId: number;
  channel: ExpiryChannel;
  contextId: number;
  unitPrice?: string;
  buyQty?: string;
  freeQty?: string;
  /** ADR-0358 #5: percent off the till price; the server sets the price from it. */
  discountPercent?: number;
  chargeEmployees: boolean;
  /** ADR-0358 #6: the people picked to share the loss; saved as the record's liability. */
  liableUserIds?: number[];
  payrollMonth?: string;
}

export function useExpiryPrices(id: number) {
  const api = useApiClient();
  return useQuery({
    queryKey: ['expiry', 'prices', id],
    queryFn: async ({ signal }) =>
      unwrap<{
        productUnitId: number | null;
        qty: string;
        /** ADR-0358 #4: the catalogue unit price in force today, the loss basis. */
        catalogUnitPrice: string | null;
        data: ExpiryPriceContext[];
      }>(await api.GET('/api/v1/expiry/items/{id}/prices', { params: { path: { id } }, signal })),
  });
}
export function useExpiryCommerce(id: number, enabled: boolean) {
  const api = useApiClient();
  return useQuery({
    ...EXPIRY_ENTRY_REFRESH,
    queryKey: ['expiry', 'commerce', id],
    enabled,
    queryFn: async ({ signal }) =>
      unwrap<ExpiryCommerceView>(
        await api.GET('/api/v1/expiry/items/{id}/commerce', { params: { path: { id } }, signal }),
      ),
  });
}
export function useExpiryReceiptSources(id: number, enabled: boolean) {
  const api = useApiClient();
  return useQuery({
    queryKey: ['expiry', 'receipt-sources', id],
    enabled,
    queryFn: async ({ signal }) =>
      unwrap<{ data: ExpiryReceiptSource[] }>(
        await api.GET('/api/v1/expiry/items/{id}/receipt-sources', {
          params: { path: { id } },
          signal,
        }),
      ),
  });
}
/** ADR-0358 #3: a warehouse-to-hall move; its state follows its order (never stored). */
export interface ExpiryMove {
  id: number;
  hallWarehouseId: number;
  hallName: string;
  qty: string;
  state: 'WAITING' | 'MOVED' | 'CANCELLED';
  movedQty: string | null;
  orderId: number;
  orderNumber: string | null;
  transfers: { id: number; number: string }[];
  createdAt: string;
  createdByName: string;
}
/** Where the record's units are now: the warehouse and the hall, after moves and sales. */
export interface ExpiryPlaces {
  warehouseLeft: string;
  hallLeft: string;
  moved: string;
  waiting: string;
  soldRetail: string;
  soldWholesale: string;
  movable: string;
  hallEmpty: boolean;
  halls: { warehouseId: number; name: string }[];
  moves: ExpiryMove[];
}

export function useExpiryPlaces(id: number) {
  const api = useApiClient();
  return useQuery({
    ...EXPIRY_ENTRY_REFRESH,
    queryKey: ['expiry', 'places', id],
    queryFn: async ({ signal }) =>
      unwrap<ExpiryPlaces>(
        await api.GET('/api/v1/expiry/items/{id}/places', { params: { path: { id } }, signal }),
      ),
  });
}

export function useExpiryMove(itemId: number) {
  const api = useApiClient();
  const cache = useQueryClient();
  return useMutation({
    mutationFn: async ({
      key,
      body,
    }: {
      key: string;
      body: { qty: string; hallWarehouseId?: number };
    }) =>
      unwrap<ExpiryPlaces>(
        await api.POST('/api/v1/expiry/items/{id}/moves', {
          params: { path: { id: itemId }, header: idempotencyKey(key) },
          body,
        }),
      ),
    onSuccess: (data) => {
      cache.setQueryData(['expiry', 'places', itemId], data);
      void cache.invalidateQueries({ queryKey: ['expiry', 'item', itemId] });
      void cache.invalidateQueries({ queryKey: ['expiry', 'history', itemId] });
    },
  });
}

export function useExpiryCommerceMutations(itemId: number) {
  const api = useApiClient();
  const cache = useQueryClient();
  const changed = (data: ExpiryCommerceView) => {
    cache.setQueryData(['expiry', 'commerce', itemId], data);
    void cache.invalidateQueries({ queryKey: ['expiry', 'item', itemId] });
    void cache.invalidateQueries({ queryKey: ['payroll'] });
  };
  return {
    source: useMutation({
      mutationFn: async (body: {
        expectedVersion: number;
        receiptLineId: number;
        qtyBase: string;
      }) =>
        unwrap<ExpiryCommerceView>(
          await api.PUT('/api/v1/expiry/items/{id}/source', {
            params: { path: { id: itemId } },
            body,
          }),
        ),
      onSuccess: changed,
    }),
    publish: useMutation({
      mutationFn: async ({ key, body }: { key: string; body: MarkdownInput }) =>
        unwrap<ExpiryCommerceView>(
          await api.POST('/api/v1/expiry/items/{id}/markdowns', {
            params: { path: { id: itemId }, header: idempotencyKey(key) },
            body,
          }),
        ),
      onSuccess: changed,
    }),
    stop: useMutation({
      mutationFn: async ({ id, key }: { id: number; key: string }) =>
        unwrap<ExpiryCommerceView>(
          await api.POST('/api/v1/expiry/markdowns/{id}/stop', {
            params: { path: { id }, header: idempotencyKey(key) },
          }),
        ),
      onSuccess: changed,
    }),
    resolve: useMutation({
      mutationFn: async ({ id, key, note }: { id: number; key: string; note: string }) =>
        unwrap<ExpiryCommerceView>(
          await api.POST('/api/v1/expiry/sale-exceptions/{id}/resolve', {
            params: { path: { id }, header: idempotencyKey(key) },
            body: { note },
          }),
        ),
      onSuccess: changed,
    }),
  };
}

export function useExpiryExceptions(enabled: boolean) {
  const api = useApiClient();
  return useInfiniteQuery({
    ...EXPIRY_ENTRY_REFRESH,
    queryKey: ['expiry', 'commerce-exceptions'],
    enabled,
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) =>
      unwrap<{ data: ExpiryExceptionView[]; nextCursor: string | null }>(
        await api.GET('/api/v1/expiry/commerce-exceptions', {
          params: { query: { cursor: pageParam } },
          signal,
        }),
      ),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
}
export function useAcknowledgeExpiryException() {
  const api = useApiClient();
  const cache = useQueryClient();
  return useMutation({
    mutationFn: async ({
      id,
      origin,
      note,
      key,
    }: {
      id: number;
      origin: ExpiryExceptionView['origin'];
      note: string;
      key: string;
    }) =>
      unwrap(
        await api.POST('/api/v1/expiry/commerce-exceptions/{id}/acknowledge', {
          params: { path: { id }, header: idempotencyKey(key) },
          body: { origin, note },
        }),
      ),
    onSuccess: () => cache.invalidateQueries({ queryKey: ['expiry'] }),
  });
}

export function useExpirySalesHistory(id: number, enabled: boolean) {
  const api = useApiClient();
  return useInfiniteQuery({
    ...EXPIRY_ENTRY_REFRESH,
    queryKey: ['expiry', 'sales-history', id],
    enabled,
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) =>
      unwrap(
        await api.GET('/api/v1/expiry/items/{id}/sales-history', {
          params: { path: { id }, query: { cursor: pageParam, limit: 50 } },
          signal,
        }),
      ),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
  });
}

export interface ExpiryMarkdownFilter {
  state?: ExpiryMarkdownState;
  channel?: ExpiryChannel;
  q?: string;
}
/** «Хугацаанаас үүссэн» (ADR-0358 #1): every markdown approval, newest first. */
export function useExpiryMarkdowns(filter: ExpiryMarkdownFilter) {
  const api = useApiClient();
  return useInfiniteQuery({
    ...EXPIRY_ENTRY_REFRESH,
    queryKey: ['expiry', 'markdowns', filter],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) =>
      unwrap<{ data: ExpiryMarkdownListRow[]; nextCursor: string | null }>(
        await api.GET('/api/v1/expiry/markdowns', {
          params: { query: { ...filter, cursor: pageParam } },
          signal,
        }),
      ),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
}
