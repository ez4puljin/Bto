import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { type components, idempotencyKey } from '@tugeel/api-client';
import { PO_SUPPLIER_STATUSES } from '@tugeel/shared/procurement';
import { useApiClient } from '@/app/api-client-context';
import { KEYS as INVENTORY_KEYS } from '@/features/inventory/api';
import { unwrap } from '@/lib/problem';

type Schemas = components['schemas'];
export type PurchaseOrderSummary = Schemas['PurchaseOrderSummary'];
export type PurchaseOrderDetail = Schemas['PurchaseOrderDetail'];
export type PurchaseOrderSupplier = Schemas['PurchaseOrderSupplier'];
export type PurchaseOrderCreate = Schemas['PurchaseOrderCreateRequest'];
export type PurchaseOrderVersion = Schemas['PurchaseOrderVersion'];
export type PoStatus = PurchaseOrderDetail['status'];
export type GridRow = Schemas['PurchaseOrderGridRow'];
export type GridPage = Schemas['PurchaseOrderGridPage'];
export type GridUnit = Schemas['PurchaseOrderGridUnit'];
export type GridReceiptLine = Schemas['PurchaseOrderGridReceiptLine'];
export type GridChange = Schemas['PurchaseOrderGridChange'];
export type GridSaveResult = Schemas['PurchaseOrderGridSaveResult'];
export type GridRefusalReason = Schemas['PurchaseOrderGridRefusal']['reason'];
export type ArrivalChange = Schemas['PurchaseOrderArrivalChange'];
export type ArrivalSaveResult = Schemas['PurchaseOrderArrivalsSaveResult'];
export type ArrivalRefusalReason = Schemas['PurchaseOrderArrivalRefusal']['reason'];
export type HistoryRow = Schemas['PurchaseOrderHistoryRow'];
export type PurchaseOrderPrint = Schemas['PurchaseOrderPrint'];
export type OrdererCandidate = Schemas['OrdererCandidate'];
export type SupplierOrderer = Schemas['SupplierOrderer'];
export type Truck = Schemas['Truck'];
export type PurchaseOrderLoad = Schemas['PurchaseOrderLoad'];
export type PurchaseOrderLoadItem = Schemas['PurchaseOrderLoadItem'];
export type LoadLine = Schemas['PurchaseOrderLoadLine'];
export type InvoiceCheck = Schemas['PurchaseOrderInvoiceCheck'];
export type InvoiceCheckLine = Schemas['PurchaseOrderInvoiceCheckLine'];
export type SupplierCandidate = Schemas['PurchaseOrderSupplierCandidate'];
export type TruckDayPlan = Schemas['TruckDayPlan'];
export type SupplierTruckPlan = Schemas['SupplierTruckPlan'];
export type ProcurementBuyer = Schemas['ProcurementBuyer'];
export type GridSuggestion = Schemas['PurchaseOrderGridSuggestion'];
export type LiveStockRow = Schemas['PurchaseOrderLiveStockRow'];
export type StockUrgency = Schemas['StockUrgency'];
export type GridFilter = 'ALL' | 'ORDERED' | 'BELOW_MIN';

/** A supplier's statuses inside an order, in their order (ADR-0115, ADR-0118). */
export const PO_STATUSES: readonly PoStatus[] = PO_SUPPLIER_STATUSES;

export const isPoStatus = (value: string | null): value is PoStatus =>
  PO_STATUSES.some((status) => status === value);

export const KEYS = {
  orders: ['procurement', 'orders'] as const,
  orderers: ['procurement', 'supplier-orderers'] as const,
  trucks: ['procurement', 'trucks'] as const,
  invoiceChecks: ['procurement', 'invoice-checks'] as const,
  candidates: ['procurement', 'orderer-candidates'] as const,
  buyers: ['procurement', 'buyers'] as const,
  liveStock: ['procurement', 'live-stock'] as const,
  supplierCandidates: ['procurement', 'supplier-candidates'] as const,
};

/** Idempotent routes take the key from the caller: one key per user intent (ADR-0004). */
type Keyed<T> = T & { key: string };

export interface PurchaseOrderFilter {
  q?: string;
  status?: PoStatus;
  supplierId?: number;
  /** Orders with a supplier the caller orders from. */
  mine?: boolean;
  /** The archived orders instead of the live ones (ADR-0118 #7). */
  archived?: boolean;
}

export function usePurchaseOrders(filter: PurchaseOrderFilter) {
  const api = useApiClient();
  return useInfiniteQuery({
    queryKey: [...KEYS.orders, 'list', filter],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) =>
      unwrap(
        await api.GET('/api/v1/purchase-orders', {
          params: {
            query: {
              q: filter.q || undefined,
              status: filter.status,
              supplierId: filter.supplierId,
              mine: filter.mine || undefined,
              archived: filter.archived || undefined,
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

export function usePurchaseOrder(id: number) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...KEYS.orders, id],
    enabled: id > 0,
    queryFn: async ({ signal }) =>
      unwrap(await api.GET('/api/v1/purchase-orders/{id}', { params: { path: { id } }, signal })),
  });
}

/**
 * The stamps the detail page polls every 30 s (ADR-0118 #3): when they move past the ones the page
 * loaded with, the yellow bar offers «Дахин ачаалах»; nothing refreshes on its own while someone
 * types.
 */
export function usePurchaseOrderVersion(id: number, enabled = true) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...KEYS.orders, id, 'version'],
    enabled: id > 0 && enabled,
    staleTime: 0,
    refetchInterval: 30_000,
    refetchOnWindowFocus: true,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/purchase-orders/{id}/version', { params: { path: { id } }, signal }),
      ),
  });
}

export const rowsKey = (id: number, supplierId: number) => [...KEYS.orders, id, 'rows', supplierId];

export interface GridQuery {
  q?: string;
  filter: GridFilter;
  warehouseId?: number;
  /** Products in this category or under it (owner 2026-10-30). */
  categoryId?: number;
}

/**
 * One supplier's grid: its products 200 at a time, with the order's lines, the facts and, once it
 * arrived, its receipt line beside them. The rows never refetch on their own (a typed cell must not
 * be swept away): the page reloads them on «Дахин ачаалах» or after its own saves.
 */
export function usePurchaseOrderRows(
  id: number,
  supplierId: number,
  query: GridQuery,
  options: { enabled?: boolean } = {},
) {
  const api = useApiClient();
  return useInfiniteQuery({
    queryKey: [...rowsKey(id, supplierId), query],
    enabled: id > 0 && supplierId > 0 && (options.enabled ?? true),
    initialPageParam: undefined as string | undefined,
    staleTime: Number.POSITIVE_INFINITY,
    refetchOnWindowFocus: false,
    queryFn: async ({ pageParam, signal }) =>
      unwrap(
        await api.GET('/api/v1/purchase-orders/{id}/suppliers/{supplierId}/rows', {
          params: {
            path: { id, supplierId },
            query: {
              q: query.q || undefined,
              filter: query.filter,
              warehouseId: query.warehouseId,
              categoryId: query.categoryId,
              cursor: pageParam,
              limit: 200,
            },
          },
          signal,
        }),
      ),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
  });
}

export type OrderFacets = Schemas['PurchaseOrderFacets'];

/**
 * How many rows the filters keep per supplier (owner 2026-10-30): the filter bar's counts and the
 * suppliers it lists. The previous counts stay on screen while the next query loads.
 */
export function useOrderFacets(
  id: number,
  query: GridQuery,
  scope: { supplierId?: number; ordererId?: number } = {},
) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...KEYS.orders, id, 'facets', query, scope],
    enabled: id > 0,
    staleTime: 30_000,
    refetchOnWindowFocus: false,
    placeholderData: keepPreviousData,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/purchase-orders/{id}/facets', {
          params: {
            path: { id },
            query: {
              q: query.q || undefined,
              filter: query.filter,
              warehouseId: query.warehouseId,
              categoryId: query.categoryId,
              supplierId: scope.supplierId,
              ordererId: scope.ordererId,
            },
          },
          signal,
        }),
      ),
  });
}

/** The order's sheets for the suppliers: all of them, or one. */
export function usePurchaseOrderPrint(id: number, supplierId: number | undefined) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...KEYS.orders, id, 'print', supplierId ?? null],
    enabled: id > 0,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/purchase-orders/{id}/print', {
          params: { path: { id }, query: { supplierId } },
          signal,
        }),
      ),
  });
}

/** One supplier's sheet fetched afresh, for a file to send (PDF, picture). */
export function useFetchPurchaseOrderSheet() {
  const api = useApiClient();
  return async (id: number, supplierId: number) =>
    unwrap(
      await api.GET('/api/v1/purchase-orders/{id}/print', {
        params: { path: { id }, query: { supplierId } },
      }),
    );
}

export interface HistoryFilter {
  userId?: number;
  supplierId?: number;
  productId?: number;
}

/** The order's history (ADR-0118 #6), newest first, 100 at a time. */
export function useOrderHistory(id: number, filter: HistoryFilter) {
  const api = useApiClient();
  return useInfiniteQuery({
    queryKey: [...KEYS.orders, id, 'history', filter],
    enabled: id > 0,
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) =>
      unwrap(
        await api.GET('/api/v1/purchase-orders/{id}/history', {
          params: { path: { id }, query: { ...filter, cursor: pageParam, limit: 100 } },
          signal,
        }),
      ),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
  });
}

/** The order's Excel files (ADR-0118 #6–#7), as blobs the page saves. */
export function usePurchaseOrderDownloads() {
  const api = useApiClient();
  return {
    exportExcel: useMutation({
      mutationFn: async (id: number) =>
        unwrap(
          await api.GET('/api/v1/purchase-orders/{id}/export.xlsx', {
            params: { path: { id } },
            parseAs: 'blob',
          }),
        ),
    }),
    historyExcel: useMutation({
      mutationFn: async ({ id, ...filter }: { id: number } & HistoryFilter) =>
        unwrap(
          await api.GET('/api/v1/purchase-orders/{id}/history.xlsx', {
            params: { path: { id }, query: filter },
            parseAs: 'blob',
          }),
        ),
    }),
  };
}

export function usePurchaseOrderMutations() {
  const api = useApiClient();
  const queryClient = useQueryClient();
  const invalidate = (...keys: (readonly unknown[])[]) =>
    Promise.all(keys.map((queryKey) => queryClient.invalidateQueries({ queryKey })));
  /** The order's new copy goes into the cache; its list and grids refresh behind it. */
  const orderChanged = async (order: PurchaseOrderDetail) => {
    const key = [...KEYS.orders, order.id];
    await queryClient.cancelQueries({ queryKey: key, exact: true });
    queryClient.setQueryData(key, order);
    await invalidate(
      [...KEYS.orders, 'list'],
      [...KEYS.orders, order.id, 'rows'],
      [...KEYS.orders, order.id, 'version'],
    );
  };

  return {
    create: useMutation({
      mutationFn: async ({ key, ...body }: Keyed<PurchaseOrderCreate>) =>
        unwrap(
          await api.POST('/api/v1/purchase-orders', {
            params: { header: idempotencyKey(key) },
            body,
          }),
        ),
      onSuccess: orderChanged,
    }),
    updateNote: useMutation({
      mutationFn: async ({ id, note }: { id: number; note: string | null }) =>
        unwrap(
          await api.PATCH('/api/v1/purchase-orders/{id}', {
            params: { path: { id } },
            body: { note },
          }),
        ),
      onSuccess: orderChanged,
    }),
    addSuppliers: useMutation({
      mutationFn: async ({ id, supplierIds }: { id: number; supplierIds: number[] }) =>
        unwrap(
          await api.POST('/api/v1/purchase-orders/{id}/suppliers', {
            params: { path: { id } },
            body: { supplierIds },
          }),
        ),
      onSuccess: orderChanged,
    }),
    removeSupplier: useMutation({
      mutationFn: async ({ id, supplierId }: { id: number; supplierId: number }) =>
        unwrap(
          await api.DELETE('/api/v1/purchase-orders/{id}/suppliers/{supplierId}', {
            params: { path: { id, supplierId } },
          }),
        ),
      onSuccess: orderChanged,
    }),
    /** One step forward or back; ARRIVED makes the supplier's draft receipt. */
    move: useMutation({
      mutationFn: async ({
        key,
        id,
        supplierId,
        to,
      }: {
        key: string;
        id: number;
        supplierId: number;
        to: PoStatus;
      }) =>
        unwrap(
          await api.POST('/api/v1/purchase-orders/{id}/suppliers/{supplierId}/status', {
            params: { path: { id, supplierId }, header: idempotencyKey(key) },
            body: { to },
          }),
        ),
      onSuccess: async (order) => {
        await orderChanged(order);
        await invalidate(INVENTORY_KEYS.receipts);
      },
    }),
    /** A truck named on the order (ADR-0121). */
    addLoad: useMutation({
      mutationFn: async ({ key, id, truckId }: { key: string; id: number; truckId: number }) =>
        unwrap(
          await api.POST('/api/v1/purchase-orders/{id}/loads', {
            params: { path: { id }, header: idempotencyKey(key) },
            body: { truckId },
          }),
        ),
      onSuccess: orderChanged,
    }),
    removeLoad: useMutation({
      mutationFn: async ({ id, loadId }: { id: number; loadId: number }) =>
        unwrap(
          await api.DELETE('/api/v1/purchase-orders/{id}/loads/{loadId}', {
            params: { path: { id, loadId } },
          }),
        ),
      onSuccess: async (order) => {
        await orderChanged(order);
        await invalidate([...KEYS.orders, order.id, 'load-lines']);
      },
    }),
    /** What a load carries of the given lines (ADR-0122); 0 takes a line off it. */
    setLoadLines: useMutation({
      mutationFn: async ({
        id,
        loadId,
        lines,
      }: {
        id: number;
        loadId: number;
        lines: { supplierId: number; productId: number; qty: string }[];
      }) =>
        unwrap(
          await api.PUT('/api/v1/purchase-orders/{id}/loads/{loadId}/lines', {
            params: { path: { id, loadId } },
            body: { lines },
          }),
        ),
      onSuccess: async (order) => {
        await orderChanged(order);
        await invalidate([...KEYS.orders, order.id, 'load-lines']);
      },
    }),
    /** A whole supplier put on a load (everything still off a truck), or taken off every load with null. */
    assignLoad: useMutation({
      mutationFn: async ({
        id,
        supplierId,
        loadId,
      }: {
        id: number;
        supplierId: number;
        loadId: number | null;
      }) =>
        unwrap(
          await api.PUT('/api/v1/purchase-orders/{id}/suppliers/{supplierId}/load', {
            params: { path: { id, supplierId } },
            body: { loadId },
          }),
        ),
      onSuccess: async (order) => {
        await orderChanged(order);
        await invalidate([...KEYS.orders, order.id, 'load-lines']);
      },
    }),
    archive: useMutation({
      mutationFn: async ({ key, id, archived }: { key: string; id: number; archived: boolean }) =>
        unwrap(
          archived
            ? await api.POST('/api/v1/purchase-orders/{id}/archive', {
                params: { path: { id }, header: idempotencyKey(key) },
              })
            : await api.POST('/api/v1/purchase-orders/{id}/unarchive', {
                params: { path: { id }, header: idempotencyKey(key) },
              }),
        ),
      onSuccess: orderChanged,
    }),
    /** Only the changed cells, each with the value it had when the page opened. */
    saveLines: useMutation({
      mutationFn: async ({
        id,
        supplierId,
        changes,
      }: {
        id: number;
        supplierId: number;
        changes: GridChange[];
      }) =>
        unwrap(
          await api.PUT('/api/v1/purchase-orders/{id}/suppliers/{supplierId}/lines', {
            params: { path: { id, supplierId } },
            body: { changes },
          }),
        ),
    }),
    /** The keepers' counts typed on the order page (boxes × pieces as a base quantity, a note). */
    saveArrivals: useMutation({
      mutationFn: async ({
        id,
        supplierId,
        changes,
      }: {
        id: number;
        supplierId: number;
        changes: ArrivalChange[];
      }) =>
        unwrap(
          await api.PUT('/api/v1/purchase-orders/{id}/suppliers/{supplierId}/arrivals', {
            params: { path: { id, supplierId } },
            body: { changes },
          }),
        ),
    }),
    /** «Хүргэх огноо, цаг» of one supplier (ADR-0259); null clears it. */
    setDelivery: useMutation({
      mutationFn: async ({
        id,
        supplierId,
        expectedAt,
      }: {
        id: number;
        supplierId: number;
        expectedAt: string | null;
      }) =>
        unwrap(
          await api.PUT('/api/v1/purchase-orders/{id}/suppliers/{supplierId}/delivery', {
            params: { path: { id, supplierId } },
            body: { expectedAt },
          }),
        ),
      onSuccess: orderChanged,
    }),
    /** «Машин» chosen with the delivery (ADR-0259): the supplier onto that truck's load. */
    placeSupplier: useMutation({
      mutationFn: async ({
        id,
        supplierId,
        truckId,
        loadId,
      }: {
        id: number;
        supplierId: number;
        truckId: number;
        /** The trip of that truck on this order (ADR-0308). */
        loadId?: number;
      }) =>
        unwrap(
          await api.PUT('/api/v1/purchase-orders/{id}/suppliers/{supplierId}/truck', {
            params: { path: { id, supplierId } },
            body: { truckId, ...(loadId === undefined ? {} : { loadId }) },
          }),
        ),
      onSuccess: async (order) => {
        await orderChanged(order);
        await invalidate([...KEYS.orders, 'truck-plan']);
      },
    }),
    /** After the page's own saves: the order's figures, its rows and its version again. */
    refreshOrder: (id: number) =>
      invalidate(
        [...KEYS.orders, id],
        [...KEYS.orders, 'list'],
        [...KEYS.orders, id, 'rows'],
        [...KEYS.orders, id, 'version'],
        INVENTORY_KEYS.receipts,
      ),
  };
}

/**
 * Every active supplier with its main-product count, one list for the supplier picker; read once a
 * minute at most, searched in the browser.
 */
export function useSupplierCandidates(enabled = true) {
  const api = useApiClient();
  return useQuery({
    queryKey: KEYS.supplierCandidates,
    enabled,
    staleTime: 60_000,
    queryFn: async ({ signal }) =>
      unwrap(await api.GET('/api/v1/procurement/supplier-candidates', { signal })).data,
  });
}

/**
 * Staff who may be named a supplier's orderer: «Захиалагч ажилтан» when that list has anyone
 * (ADR-0308); `all`: every holder of the right to type quantities (the list's «Нэмэх»).
 */
export function useOrdererCandidates(enabled: boolean, all = false) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...KEYS.candidates, all ? 'all' : 'listed'],
    enabled,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/procurement/orderer-candidates', {
          params: { query: all ? { all: 'true' } : {} },
          signal,
        }),
      ),
  });
}

export function useSupplierOrderer(supplierId: number) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...KEYS.orderers, supplierId],
    enabled: supplierId > 0,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/procurement/supplier-orderers/{supplierId}', {
          params: { path: { supplierId } },
          signal,
        }),
      ),
  });
}

export function useSetSupplierOrderer(supplierId: number) {
  const api = useApiClient();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (userId: number | null) =>
      unwrap(
        await api.PUT('/api/v1/procurement/supplier-orderers/{supplierId}', {
          params: { path: { supplierId } },
          body: { userId },
        }),
      ),
    onSuccess: async (orderer) => {
      queryClient.setQueryData([...KEYS.orderers, supplierId], orderer);
      await queryClient.invalidateQueries({ queryKey: KEYS.orders });
    },
  });
}

/** The company's active trucks (ADR-0121), for the order's «Машин нэмэх». */
export function useTrucks(enabled = true, all = false) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...KEYS.trucks, all ? 'all' : 'active'],
    enabled,
    staleTime: 60_000,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/procurement/trucks', {
          params: { query: all ? { all: 'true' } : {} },
          signal,
        }),
      ),
  });
}

/**
 * The truck picker's figures beside the delivery time (ADR-0259): capacity, what is planned on the
 * truck that day across all orders, this supplier's weight and what is left.
 */
export function useSupplierTruckPlan(
  orderId: number,
  supplierId: number,
  truckId: number | undefined,
  date: string | undefined,
  loadId?: number,
) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...KEYS.orders, 'truck-plan', orderId, supplierId, truckId, date, loadId],
    enabled: truckId !== undefined,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/purchase-orders/{id}/suppliers/{supplierId}/truck-plan', {
          params: {
            path: { id: orderId, supplierId },
            query: {
              truckId: truckId ?? 0,
              ...(date ? { date } : {}),
              ...(loadId === undefined ? {} : { loadId }),
            },
          },
          signal,
        }),
      ),
  });
}

export function useUpdateTruck() {
  const api = useApiClient();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({
      id,
      ...body
    }: {
      id: number;
      name?: string;
      plate?: string | null;
      capacityKg?: string | null;
      isActive?: boolean;
    }) =>
      unwrap(
        await api.PATCH('/api/v1/procurement/trucks/{id}', { params: { path: { id } }, body }),
      ),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: KEYS.trucks });
    },
  });
}

/**
 * The order's lines for the loading dialog (ADR-0122): ordered, on which truck, remaining; searched
 * by code, name or supplier, narrowed to a supplier or to the unassigned, 200 a page.
 */
export function useLoadLines(
  id: number,
  query: { q?: string; supplierId?: number; unassigned?: boolean; urgent?: boolean },
  enabled = true,
) {
  const api = useApiClient();
  return useInfiniteQuery({
    queryKey: [...KEYS.orders, id, 'load-lines', query],
    enabled: id > 0 && enabled,
    initialPageParam: undefined as string | undefined,
    staleTime: 30_000,
    queryFn: async ({ pageParam, signal }) =>
      unwrap(
        await api.GET('/api/v1/purchase-orders/{id}/load-lines', {
          params: {
            path: { id },
            query: {
              q: query.q || undefined,
              supplierId: query.supplierId,
              unassigned: query.unassigned ? 'true' : undefined,
              sort: query.urgent ? 'URGENCY' : undefined,
              cursor: pageParam,
              limit: 200,
            },
          },
          signal,
        }),
      ),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
  });
}

/** The AI's checks of a supplier's invoice photos (ADR-0122), newest first. */
export function useInvoiceChecks(id: number, supplierId: number, enabled = true) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...KEYS.invoiceChecks, id, supplierId],
    enabled: id > 0 && supplierId > 0 && enabled,
    staleTime: 30_000,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/purchase-orders/{id}/suppliers/{supplierId}/invoice-checks', {
          params: { path: { id, supplierId } },
          signal,
        }),
      ),
  });
}

/** Runs the AI check of an uploaded invoice photo; the call lasts as long as the model takes. */
export function useRunInvoiceCheck() {
  const api = useApiClient();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({
      id,
      supplierId,
      fileId,
    }: {
      id: number;
      supplierId: number;
      fileId: number;
    }) =>
      unwrap(
        await api.POST('/api/v1/purchase-orders/{id}/suppliers/{supplierId}/invoice-checks', {
          params: { path: { id, supplierId } },
          body: { fileId },
        }),
      ),
    onSuccess: async (check) => {
      await queryClient.invalidateQueries({
        queryKey: [...KEYS.invoiceChecks, check.orderId, check.supplierId],
      });
    },
  });
}

export function useCreateTruck() {
  const api = useApiClient();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (body: { name: string; plate: string | null; capacityKg: string | null }) =>
      unwrap(await api.POST('/api/v1/procurement/trucks', { body })),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: KEYS.trucks });
    },
  });
}

/** «Захиалагч ажилтан» (ADR-0308): the staff a supplier's orderer is chosen from. */
export function useProcurementBuyers(enabled = true) {
  const api = useApiClient();
  return useQuery({
    queryKey: KEYS.buyers,
    enabled,
    queryFn: async ({ signal }) => unwrap(await api.GET('/api/v1/procurement/buyers', { signal })),
  });
}

/** Adding to and taking off the list, and «Шилжүүлэх» of a leaving orderer's suppliers. */
export function useBuyerMutations() {
  const api = useApiClient();
  const queryClient = useQueryClient();
  const changed = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: KEYS.buyers }),
      queryClient.invalidateQueries({ queryKey: KEYS.candidates }),
      queryClient.invalidateQueries({ queryKey: KEYS.orderers }),
      queryClient.invalidateQueries({ queryKey: KEYS.orders }),
    ]);
  };
  return {
    add: useMutation({
      mutationFn: async (userId: number) =>
        unwrap(
          await api.PUT('/api/v1/procurement/buyers/{userId}', {
            params: { path: { userId } },
          }),
        ),
      onSuccess: changed,
    }),
    remove: useMutation({
      mutationFn: async (userId: number) =>
        unwrap(
          await api.DELETE('/api/v1/procurement/buyers/{userId}', {
            params: { path: { userId } },
          }),
        ),
      onSuccess: changed,
    }),
    handover: useMutation({
      mutationFn: async ({ key, ...body }: Keyed<{ fromUserId: number; toUserId: number }>) =>
        unwrap(
          await api.POST('/api/v1/procurement/buyers/handover', {
            params: { header: idempotencyKey(key) },
            body,
          }),
        ),
      onSuccess: changed,
    }),
  };
}

/**
 * «Нөөц» read live (ADR-0308): the home warehouse's available and the supermarket's, for the rows
 * shown, again every 15 seconds while the page is visible.
 */
export function useLiveStock(productIds: readonly number[]) {
  const api = useApiClient();
  const ids = [...new Set(productIds)].sort((a, b) => a - b).slice(0, 500);
  return useQuery({
    queryKey: [...KEYS.liveStock, ids.join(',')],
    enabled: ids.length > 0,
    refetchInterval: 15_000,
    refetchIntervalInBackground: false,
    placeholderData: keepPreviousData,
    queryFn: async ({ signal }) => {
      const rows = unwrap(
        await api.GET('/api/v1/purchase-orders/live-stock', {
          params: { query: { productIds: ids.join(',') } },
          signal,
        }),
      );
      return new Map(rows.map((row) => [row.productId, row]));
    },
  });
}
