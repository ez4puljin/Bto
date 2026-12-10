import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { type components } from '@tugeel/api-client';
import { useApiClient } from '@/app/api-client-context';
import { unwrap } from '@/lib/problem';

type Schemas = components['schemas'];
export type ReorderRow = Schemas['ReorderRow'];
export type ReorderLocationRow = Schemas['ReorderLocationRow'];
export type ReorderPage = Schemas['ReorderPage'];
export type ReorderStatus = ReorderRow['status'];
export type ReorderSuggestion = Schemas['ReorderSuggestion'];
export type DecisionOptions = Schemas['ReorderDecisionOptions'];
export type DecisionOrder = Schemas['ReorderDecisionOrder'];
export type DecisionResult = Schemas['ReorderDecisionResult'];
export type NeverRow = Schemas['ReorderNeverRow'];
export type ReorderStatusFilter = 'ATTENTION' | 'ALL' | 'OUT' | 'LOW';
export type ReorderAlerts = Schemas['ReorderAlerts'];
export type ReorderAlertKind = keyof ReorderAlerts['counts'];
export type AlertTransfer = Schemas['ReorderAlertTransfer'];
export type BulkPreview = Schemas['ReorderBulkPreview'];
export type BulkItem = Schemas['ReorderBulkItem'];
export type BulkResult = Schemas['ReorderBulkResult'];
export type BulkRequestLine = Schemas['ReorderBulkRequestLine'];
/** The alert lines that filter the window to their products (ADR-0260). */
export type ProductAlertKind = 'MIN' | 'OUT' | 'SURGE' | 'OVERSTOCK' | 'TRANSFER' | 'NO_SUPPLIER';
export const PRODUCT_ALERT_KINDS: readonly ProductAlertKind[] = [
  'MIN',
  'OUT',
  'SURGE',
  'OVERSTOCK',
  'TRANSFER',
  'NO_SUPPLIER',
];
/** The panel's lines, in this order (ADR-0260). */
export const REORDER_ALERT_KINDS: readonly ReorderAlertKind[] = [
  'MIN',
  'OUT',
  'LATE',
  'SURGE',
  'OVERSTOCK',
  'TRANSFER',
  'NO_SUPPLIER',
  'PLAN',
];

export const REORDER_STATUS_FILTERS: readonly ReorderStatusFilter[] = [
  'ATTENTION',
  'ALL',
  'OUT',
  'LOW',
];

export interface ReorderFilter {
  warehouseId?: number;
  storesOnly?: boolean;
  status: ReorderStatusFilter;
  supplierId?: number;
  categoryId?: number;
  q?: string;
  /** Only the products of one alert line (ADR-0260). */
  alert?: ProductAlertKind;
}

/** The window refreshes itself this often while its tab is in view (ADR-0257). */
export const REORDER_REFRESH_MS = 15_000;

/**
 * «Захиалах барааны хяналт» (ADR-0257): pages of 100 by cursor; every loaded page is fetched again
 * every 15 seconds while the tab is visible (React Query pauses the interval in a hidden tab), and
 * the rows on screen stay while a new filter loads.
 */
export function useReorder(filter: ReorderFilter) {
  const api = useApiClient();
  return useInfiniteQuery({
    queryKey: ['procurement', 'reorder', filter],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) =>
      unwrap(
        await api.GET('/api/v1/procurement/reorder', {
          params: {
            query: {
              ...filter,
              storesOnly: filter.storesOnly || undefined,
              q: filter.q || undefined,
              cursor: pageParam,
              limit: 100,
            },
          },
          signal,
        }),
      ),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
    refetchInterval: REORDER_REFRESH_MS,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
  });
}

const NEVER_KEY = ['procurement', 'reorder-never'] as const;
const OPTIONS_KEY = ['procurement', 'reorder-options'] as const;
const ALERTS_KEY = ['procurement', 'reorder-alerts'] as const;
const BULK_KEY = ['procurement', 'reorder-bulk'] as const;

/** The alerts and the menu's badge are read again this often (ADR-0260). */
export const REORDER_ALERTS_REFRESH_MS = 60_000;

/** «Анхааруулга» (ADR-0260): every alert line with its count and items, read every minute. */
export function useReorderAlerts() {
  const api = useApiClient();
  return useQuery({
    queryKey: [...ALERTS_KEY, 'lines'],
    queryFn: async ({ signal }) =>
      unwrap(await api.GET('/api/v1/procurement/reorder/alerts', { signal })),
    placeholderData: keepPreviousData,
    refetchInterval: REORDER_ALERTS_REFRESH_MS,
    refetchIntervalInBackground: false,
  });
}

/** The menu entry's badge (ADR-0260): the alerts' total, read every minute. */
export function useReorderAlertCount() {
  const api = useApiClient();
  return useQuery({
    queryKey: [...ALERTS_KEY, 'count'],
    queryFn: async ({ signal }) =>
      unwrap(await api.GET('/api/v1/procurement/reorder/alerts/count', { signal })),
    refetchInterval: REORDER_ALERTS_REFRESH_MS,
    refetchIntervalInBackground: false,
    staleTime: 30_000,
  });
}

/**
 * «Саналыг захиалгад нэмэх» (ADR-0260): the supplier's open orders and the products the chosen one
 * would take. Read when the dialog opens or the order changes, never by the window's refresh.
 */
export function useBulkPreview(supplierId: number, orderId: number | undefined) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...BULK_KEY, supplierId, orderId ?? null],
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/procurement/reorder/suppliers/{supplierId}/bulk', {
          params: { path: { supplierId }, query: { orderId } },
          signal,
        }),
      ),
    placeholderData: keepPreviousData,
    staleTime: Infinity,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
}

/** «Нэмэх»: the chosen lines in one request; the window, the alerts and the orders are read again. */
export function useBulkAdd() {
  const api = useApiClient();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      supplierId: number;
      orderId: number;
      replace: boolean;
      lines: BulkRequestLine[];
    }) => {
      const { supplierId, ...body } = input;
      return unwrap(
        await api.PUT('/api/v1/procurement/reorder/suppliers/{supplierId}/bulk', {
          params: { path: { supplierId } },
          body,
        }),
      );
    },
    onSuccess: () =>
      Promise.all(
        [['procurement', 'reorder'], ALERTS_KEY, ['procurement', 'orders']].map((queryKey) =>
          queryClient.invalidateQueries({ queryKey }),
        ),
      ),
  });
}

/**
 * The «Захиалах» and «Энэ удаа захиалахгүй» dialogs' data (ADR-0258): units, the suggestion and the
 * open orders of the product's main supplier. Read once when the dialog opens: the window's 15 s
 * refresh never touches it, so a dialog being filled is not swept away.
 */
export function useDecisionOptions(productId: number) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...OPTIONS_KEY, productId],
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/procurement/reorder/products/{productId}/orders', {
          params: { path: { productId } },
          signal,
        }),
      ),
    staleTime: Infinity,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
}

/** «Огт захиалахгүй бараа» (ADR-0258): pages of 100. */
export function useNeverOrdered(q: string) {
  const api = useApiClient();
  return useInfiniteQuery({
    queryKey: [...NEVER_KEY, q],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) =>
      unwrap(
        await api.GET('/api/v1/procurement/reorder/never', {
          params: { query: { q: q || undefined, cursor: pageParam, limit: 100 } },
          signal,
        }),
      ),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
  });
}

/**
 * The reorder window's decisions (ADR-0258). Each refreshes the window, the never-ordered list and
 * the order pages (a decision changes an order's line or lock).
 */
export function useReorderDecisions() {
  const api = useApiClient();
  const queryClient = useQueryClient();
  const refresh = () =>
    Promise.all(
      [['procurement', 'reorder'], NEVER_KEY, ALERTS_KEY, ['procurement', 'orders']].map(
        (queryKey) => queryClient.invalidateQueries({ queryKey }),
      ),
    );
  return {
    order: useMutation({
      mutationFn: async (input: {
        productId: number;
        orderId: number;
        productUnitId: number;
        qty: string;
        previousUnitId: number | null;
        previousQty: string | null;
      }) => {
        const { productId, ...body } = input;
        return unwrap(
          await api.PUT('/api/v1/procurement/reorder/products/{productId}/line', {
            params: { path: { productId } },
            body,
          }),
        );
      },
      onSuccess: refresh,
    }),
    skip: useMutation({
      mutationFn: async (input: {
        productId: number;
        orderId: number;
        reason: string;
        previousUnitId: number | null;
        previousQty: string | null;
      }) => {
        const { productId, ...body } = input;
        return unwrap(
          await api.PUT('/api/v1/procurement/reorder/products/{productId}/skip', {
            params: { path: { productId } },
            body,
          }),
        );
      },
      onSuccess: refresh,
    }),
    unskip: useMutation({
      mutationFn: async (input: { productId: number; orderId: number }) => {
        unwrap(
          await api.DELETE('/api/v1/procurement/reorder/products/{productId}/skip', {
            params: { path: { productId: input.productId }, query: { orderId: input.orderId } },
          }),
        );
      },
      onSuccess: refresh,
    }),
    never: useMutation({
      mutationFn: async (input: { productId: number; reason: string }) => {
        unwrap(
          await api.PUT('/api/v1/procurement/reorder/never/{productId}', {
            params: { path: { productId: input.productId } },
            body: { reason: input.reason },
          }),
        );
      },
      onSuccess: refresh,
    }),
    restore: useMutation({
      mutationFn: async (productId: number) => {
        unwrap(
          await api.DELETE('/api/v1/procurement/reorder/never/{productId}', {
            params: { path: { productId } },
          }),
        );
      },
      onSuccess: refresh,
    }),
    deactivate: useMutation({
      mutationFn: async (productId: number) => {
        unwrap(
          await api.POST('/api/v1/procurement/reorder/never/{productId}/deactivate', {
            params: { path: { productId } },
          }),
        );
      },
      onSuccess: refresh,
    }),
  };
}
