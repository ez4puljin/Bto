import {
  keepPreviousData,
  type QueryClient,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { type components, idempotencyKey, type paths } from '@tugeel/api-client';
import { Decimal } from '@tugeel/shared/money';
import { useCallback, useMemo } from 'react';
import { useApiClient } from '@/app/api-client-context';
import { ATTENTION_KEY } from '@/features/home/api';
import { unwrap } from '@/lib/problem';
import { useWarehouseOptions } from './helpers';

type Schemas = components['schemas'];
export type Bin = Schemas['Bin'];
export type BinType = Bin['type'];
export type BinCreate = Schemas['BinCreateRequest'];
export type BinRangeRequest = Schemas['BinRangeRequest'];
export type BinRangeResult = Schemas['BinRangeResult'];
export type ProductLocation = Schemas['ProductLocation'];
export type StockMovement = Schemas['StockMovement'];
export type LowStockRow = Schemas['LowStockRow'];
export type MovementDocType = NonNullable<
  NonNullable<
    NonNullable<paths['/api/v1/stock/movements']['get']['parameters']['query']>['docType']
  >
>;
export type LocationRequest = Schemas['ProductLocationRequest'];
export type IssueRevise = Schemas['IssueReviseRequest'];
export type IssueRevision = Schemas['IssueRevision'];
export type ReceiptRevise = Schemas['ReceiptReviseRequest'];
export type ReceiptSummary = Schemas['ReceiptSummary'];
export type AwaitedReceipt = Schemas['AwaitedReceipt'];
export type ReceiptArrivalRequest = Schemas['ReceiptArrivalRequest'];
export type ReceiptPostponeRequest = Schemas['ReceiptPostponeRequest'];
export type ReceiptDetail = Schemas['ReceiptDetail'];
export type ReceiptDeletion = Schemas['ReceiptDeletion'];
export type ReceiptLine = Schemas['ReceiptLine'] & {
  printedUnitPrice?: string | null;
  printedPriceFactor?: string | null;
};
export type ReceiptCreate = Schemas['ReceiptCreateRequest'];
export type ReceiptUpdate = Schemas['ReceiptUpdateRequest'];
export type ReceiptLineRequest = Schemas['ReceiptLineRequest'];
export type ReceiptLineUpdate = Schemas['ReceiptLineUpdateRequest'] & {
  printedUnitPrice?: string | null;
};
export type ReceiptCostRequest = Schemas['ReceiptCostRequest'];
export type ReceiptCosting = Schemas['ReceiptCosting'];
export type ReceiptCostingLine = Schemas['ReceiptCostingLine'];
export type ReceiptStatus = ReceiptDetail['status'];
export type ReceiptPaymentMethod = ReceiptDetail['paymentMethod'];
export type ReceiptPaymentAccount = Schemas['ReceiptPaymentAccount'];
export type LastReceiptPrice = Schemas['LastReceiptPrice'];
export type ErkhetLastReceiptPrice = Schemas['ErkhetLastReceiptPrice'];
export type ReceiptDiscount = Schemas['ReceiptDiscount'];
export type ReceiptDiscountRequest = Schemas['ReceiptDiscountRequest'];
export type BinMoveSummary = Schemas['BinMoveSummary'];
export type BinMoveDetail = Schemas['BinMoveDetail'];
export type BinMoveCreate = Schemas['BinMoveCreateRequest'];
export type AdjustmentSummary = Schemas['AdjustmentSummary'];
export type AdjustmentDetail = Schemas['AdjustmentDetail'];
export type AdjustmentCreate = Schemas['AdjustmentCreateRequest'];
export type AdjustmentLineRequest = Schemas['AdjustmentLineRequest'];
export type AdjustmentReason = AdjustmentDetail['reason'];
/** The reasons people may choose (OPENING_REVERSAL comes only from an import revert). */
export type RequestableReason = AdjustmentCreate['reason'];
export type AdjustmentStatus = AdjustmentDetail['status'];
export type ProductStock = Schemas['ProductStock'];
export type ProductStockDetail = Schemas['ProductStockDetail'];
export type ReconciliationRun = Schemas['ReconciliationRun'];

export const KEYS = {
  stock: ['inventory', 'stock'] as const,
  bins: ['inventory', 'bins'] as const,
  locations: ['inventory', 'locations'] as const,
  receipts: ['inventory', 'receipts'] as const,
  archive: ['inventory', 'archive'] as const,
  moves: ['inventory', 'moves'] as const,
  adjustments: ['inventory', 'adjustments'] as const,
  reconciliation: ['inventory', 'reconciliation'] as const,
  transfers: ['inventory', 'transfers'] as const,
  stocktakes: ['inventory', 'stocktakes'] as const,
  issues: ['inventory', 'issues'] as const,
  expenseTypes: ['inventory', 'issue-expense-types'] as const,
};

/** Idempotent routes take the key from the caller: one key per user intent (ADR-0004). */
type Keyed<T> = T & { key: string };

/**
 * The stock list's filters: the search, the warehouse whose quantities show, «only in stock», and
 * the product list's filters (category, stage, conditions, a segment; owner 2026-11-10).
 */
export interface StockFilter {
  q?: string;
  warehouseId?: number;
  inStock?: boolean;
  categoryId?: number;
  status?: Schemas['StockQueryRequest']['status'];
  saleReady?: boolean;
  where?: Schemas['StockQueryRequest']['where'];
  segmentId?: number;
}

/** The stock list (`POST /stock/query`): rows in the catalog's order, the total on the first page. */
export function useStock(filter: StockFilter) {
  const api = useApiClient();
  return useInfiniteQuery({
    queryKey: [...KEYS.stock, 'list', filter],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) =>
      unwrap(
        await api.POST('/api/v1/stock/query', {
          body: {
            ...(filter.q ? { q: filter.q } : {}),
            ...(filter.warehouseId === undefined ? {} : { warehouseId: filter.warehouseId }),
            ...(filter.inStock ? { inStock: true } : {}),
            ...(filter.categoryId === undefined ? {} : { categoryId: filter.categoryId }),
            ...(filter.status === undefined ? {} : { status: filter.status }),
            ...(filter.saleReady === undefined ? {} : { saleReady: filter.saleReady }),
            ...(filter.where === undefined ? {} : { where: filter.where }),
            ...(filter.segmentId === undefined ? {} : { segmentId: filter.segmentId }),
            ...(pageParam === undefined ? {} : { cursor: pageParam }),
            limit: 50,
          },
          signal,
        }),
      ),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
  });
}

export type ArchivedDocument = Schemas['ArchivedDocument'];

/** «Архив» (ADR-0362): the documents deleted from their ledgers, newest first. */
export function useArchive() {
  const api = useApiClient();
  return useQuery({
    queryKey: KEYS.archive,
    queryFn: async ({ signal }) => unwrap(await api.GET('/api/v1/archive', { signal })),
  });
}

export function useProductStock(productId: number, enabled = true) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...KEYS.stock, 'product', productId],
    enabled,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/stock/products/{id}', {
          params: { path: { id: productId } },
          signal,
        }),
      ),
  });
}

export type SimilarProducts = Schemas['SimilarProducts'];

/**
 * «Төстэй бараа (AI)» (ADR-0231): the product and those of its kind and size with their stock,
 * asked only when the panel opens (a model call each time; kept a few minutes).
 */
export function useSimilarProducts(productId: number | undefined) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...KEYS.stock, 'similar', productId],
    enabled: productId !== undefined,
    staleTime: 5 * 60_000,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/stock/similar/{productId}', {
          params: { path: { productId: productId ?? 0 } },
          signal,
        }),
      ),
  });
}

/** The warehouses whose stock the stock list shows (its warehouse filter's kinds). */
export const STOCK_KINDS = ['WHOLESALE', 'STORE', 'VEHICLE', 'TRANSIT'] as const;

/**
 * The warehouses with stock on hand in any of these rows (owner 2026-11-20: «бүх бараа нэг
 * байршил дээр үлдэгдэл 0 байвал тухайн байршлыг харуулдаггүй»), in the warehouse list's order;
 * a warehouse outside it (archived, say) that still holds stock comes last.
 */
export function useStockWarehouses(rows: readonly ProductStock[]): number[] {
  const { options } = useWarehouseOptions(STOCK_KINDS);
  return useMemo(() => {
    const holding = new Set<number>();
    for (const row of rows) {
      for (const balance of row.warehouses) {
        if (!new Decimal(balance.onHand).isZero()) holding.add(balance.warehouseId);
      }
    }
    const ordered = options.map((warehouse) => warehouse.id).filter((id) => holding.has(id));
    const rest = [...holding].filter((id) => !ordered.includes(id)).sort((a, b) => a - b);
    return [...ordered, ...rest];
  }, [rows, options]);
}

/** One warehouse's on hand of a stock row; null when it has none there. */
export function onHandIn(row: ProductStock, warehouseId: number): string | null {
  const balance = row.warehouses.find((entry) => entry.warehouseId === warehouseId);
  return balance && !new Decimal(balance.onHand).isZero() ? balance.onHand : null;
}

/** The last reconciliation run, for the admins' banner. */
export interface MovementFilter {
  productId?: number;
  warehouseId?: number;
  binId?: number;
  docType?: MovementDocType;
  from?: string;
  to?: string;
}

/** Movement history (SPEC §8.2 #1): ledger rows newest first, 50 at a time. */
export function useStockMovements(filter: MovementFilter) {
  const api = useApiClient();
  return useInfiniteQuery({
    queryKey: [...KEYS.stock, 'movements', filter],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) =>
      unwrap(
        await api.GET('/api/v1/stock/movements', {
          params: { query: { ...filter, cursor: pageParam, limit: 50 } },
          signal,
        }),
      ),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
  });
}

/** Each warehouse keeps its own cursor; a finished list is never fetched again by Load more. */
export function useLowStock(
  warehouseIds: readonly number[],
  filter: { status?: 'OUT' | 'LOW'; supplier?: string } = {},
) {
  const api = useApiClient();
  return useInfiniteQuery({
    queryKey: [...KEYS.stock, 'low', warehouseIds, filter],
    enabled: warehouseIds.length > 0,
    initialPageParam: warehouseIds.map((warehouseId) => ({
      warehouseId,
      cursor: undefined as string | undefined,
    })),
    queryFn: async ({ pageParam, signal }) => {
      const pages = await Promise.all(
        pageParam.map(async ({ warehouseId, cursor }) => {
          const page = unwrap(
            await api.GET('/api/v1/stock/low', {
              params: { query: { warehouseId, ...filter, cursor, limit: 100 } },
              signal,
            }),
          );
          return { ...page, warehouseId };
        }),
      );
      return {
        data: pages.flatMap((page) =>
          page.data.map((row) => ({ ...row, warehouseId: page.warehouseId })),
        ),
        next: pages.flatMap((page) =>
          page.nextCursor === null
            ? []
            : [{ warehouseId: page.warehouseId, cursor: page.nextCursor }],
        ),
      };
    },
    getNextPageParam: (page) => (page.next.length > 0 ? page.next : undefined),
  });
}

export function useReconciliation(enabled: boolean) {
  const api = useApiClient();
  return useQuery({
    queryKey: KEYS.reconciliation,
    enabled,
    queryFn: async ({ signal }) =>
      unwrap(await api.GET('/api/v1/stock/reconciliation/latest', { signal })).lastRun,
  });
}

export interface BinFilter {
  warehouseId?: number;
  q?: string;
  archived?: boolean;
}

export function useBins(filter: BinFilter) {
  const api = useApiClient();
  const { warehouseId } = filter;
  return useInfiniteQuery({
    queryKey: [...KEYS.bins, 'list', filter],
    enabled: warehouseId !== undefined,
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) =>
      unwrap(
        await api.GET('/api/v1/bins', {
          params: {
            query: {
              warehouseId: warehouseId ?? 0,
              q: filter.q || undefined,
              archived: filter.archived,
              cursor: pageParam,
              limit: 100,
            },
          },
          signal,
        }),
      ),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
  });
}

/** One bin by id (a filter that remembers a shelf); off without an id. */
export function useBin(id: number | undefined) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...KEYS.bins, 'one', id],
    enabled: id !== undefined,
    queryFn: async ({ signal }) =>
      unwrap(await api.GET('/api/v1/bins/{id}', { params: { path: { id: id ?? 0 } }, signal })),
  });
}

/** A scanned shelf label in a warehouse; a mutation because every scan is a new question. */
export function useBinLookup() {
  const api = useApiClient();
  return useMutation({
    mutationFn: async ({ warehouseId, code }: { warehouseId: number; code: string }) =>
      unwrap(await api.GET('/api/v1/bins/lookup', { params: { query: { warehouseId, code } } })),
  });
}

export function useProductLocations(productId: number, enabled = true) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...KEYS.locations, productId],
    enabled,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/product-locations', {
          params: { query: { productId, limit: 200 } },
          signal,
        }),
      ).data,
  });
}

/**
 * Home warehouses and fixed shelves of a page of products (the product list, ADR-0037): one
 * request per page, none while `enabled` is false.
 */
export function useProductLocationsOf(productIds: readonly number[], enabled: boolean) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...KEYS.locations, 'of', productIds],
    enabled: enabled && productIds.length > 0,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/product-locations', {
          params: { query: { productIds: [...productIds] } },
          signal,
        }),
      ).data,
  });
}

export interface ReceiptFilter {
  /** Receipts with a line in this warehouse (ADR-0099). */
  warehouseId?: number;
  status?: ReceiptStatus;
  costingPending?: boolean;
  /** Posted receipts some of whose goods have not arrived yet (ADR-0421). */
  awaited?: boolean;
  q?: string;
  supplierId?: number;
  /** Receipts with a line of this product. */
  productId?: number;
  /** The delivery note's date range (inclusive). */
  from?: string;
  to?: string;
}

export function useReceipts(filter: ReceiptFilter) {
  const api = useApiClient();
  return useInfiniteQuery({
    queryKey: [...KEYS.receipts, 'list', filter],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) =>
      unwrap(
        await api.GET('/api/v1/receipts', {
          params: {
            query: {
              warehouseId: filter.warehouseId,
              status: filter.status,
              costingPending: filter.costingPending,
              awaited: filter.awaited || undefined,
              q: filter.q || undefined,
              supplierId: filter.supplierId,
              productId: filter.productId,
              from: filter.from || undefined,
              to: filter.to || undefined,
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

/** One receipt; `enabled: false` while the page is a new receipt that does not exist yet. */
export function useReceipt(id: number, enabled = true) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...KEYS.receipts, id],
    enabled,
    queryFn: async ({ signal }) =>
      unwrap(await api.GET('/api/v1/receipts/{id}', { params: { path: { id } }, signal })),
  });
}

/** What deleting a posted receipt would do to the stock (ADR-0434): read afresh each time it is asked. */
export function useReceiptDeletion(id: number, enabled: boolean) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...KEYS.receipts, id, 'deletion'],
    enabled,
    staleTime: 0,
    gcTime: 0,
    queryFn: async ({ signal }) =>
      unwrap(await api.GET('/api/v1/receipts/{id}/deletion', { params: { path: { id } }, signal })),
  });
}

/**
 * The latest copy of a receipt in the cache, read when a queued scan runs (ADR-0047 #2): line
 * changes write the returned draft there before the next scan looks for its line. Takes the id
 * at the call, since a new receipt gets its id from its first scan.
 */
export function useReceiptSnapshot(): (id: number) => ReceiptDetail | undefined {
  const queryClient = useQueryClient();
  return useCallback(
    (id: number) => queryClient.getQueryData<ReceiptDetail>([...KEYS.receipts, id]),
    [queryClient],
  );
}

/** «Ирэх бараа» (ADR-0421): the receipts whose goods are awaited, the earliest day first. */
export function useAwaitedReceipts(warehouseId?: number) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...KEYS.receipts, 'awaited', warehouseId ?? null],
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/receipts/awaited', {
          params: { query: { warehouseId } },
          signal,
        }),
      ),
  });
}

/** Posted receipts waiting for their costs, newest first: the accountant's queue (ADR-0047 #1). */
export function usePendingReceipts(enabled = true) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...KEYS.receipts, 'pending'],
    enabled,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/receipts', {
          params: { query: { costingPending: true, limit: 200 } },
          signal,
        }),
      ).data,
  });
}

/**
 * The latest delivery-note price of these products, from any supplier (ADR-0099 #3; cost holders
 * only): none while `enabled` is false.
 */
export function useLastReceiptPrices(productIds: readonly number[], enabled: boolean) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...KEYS.receipts, 'last-prices', productIds],
    enabled: enabled && productIds.length > 0,
    staleTime: 60_000,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/receipts/last-prices', {
          params: { query: { productIds: [...productIds] } },
          signal,
        }),
      ),
  });
}

/**
 * Erkhet's last 2026 receipt price of these products (ADR-0353; cost holders only): a reference
 * loaded once from Erkhet, none while `enabled` is false.
 */
export function useErkhetLastReceiptPrices(productIds: readonly number[], enabled: boolean) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...KEYS.receipts, 'erkhet-last-prices', productIds],
    enabled: enabled && productIds.length > 0,
    staleTime: 60_000,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/erkhet/last-receipt-prices', {
          params: { query: { productIds: [...productIds] } },
          signal,
        }),
      ),
  });
}

/** The line panel's «Өмнөх орлого»: Bto's last receipt price or Erkhet's (ADR-0353). */
export type LastPriceHint =
  { source: 'BTO'; price: LastReceiptPrice } | { source: 'ERKHET'; price: ErkhetLastReceiptPrice };

/**
 * The newer of Bto's last receipt price and Erkhet's, by calendar date (owner 2026-12-14,
 * ADR-0353): on the same day Bto's wins; when only one exists it is the one.
 */
export function newerLastPrice(
  bto: LastReceiptPrice | null,
  erkhet: ErkhetLastReceiptPrice | null,
): LastPriceHint | null {
  if (bto && (!erkhet || bto.date.slice(0, 10) >= erkhet.date.slice(0, 10))) {
    return { source: 'BTO', price: bto };
  }
  return erkhet ? { source: 'ERKHET', price: erkhet } : null;
}

/**
 * A posted receipt's costing with each arrived line's previous price (ADR-0115): the accountant's
 * price check (inventory.costs.manage).
 */
export function useReceiptCosting(id: number, enabled: boolean) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...KEYS.receipts, id, 'costing'],
    enabled,
    queryFn: async ({ signal }) =>
      unwrap(await api.GET('/api/v1/receipts/{id}/costing', { params: { path: { id } }, signal })),
  });
}

/** The cash boxes and bank accounts a receipt paid at once may name (inventory.receipts.manage). */
/** The accounts a receipt's bill may credit (ADR-0154). */
export function useReceiptCounterAccounts(enabled = true) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...KEYS.receipts, 'counter-accounts'],
    enabled,
    staleTime: 5 * 60_000,
    queryFn: async ({ signal }) =>
      unwrap(await api.GET('/api/v1/receipts/counter-accounts', { signal })),
  });
}

export function useReceiptPaymentAccounts(enabled = true) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...KEYS.receipts, 'payment-accounts'],
    enabled,
    staleTime: 5 * 60_000,
    queryFn: async ({ signal }) =>
      unwrap(await api.GET('/api/v1/receipts/payment-accounts', { signal })),
  });
}

export function useBinMoves(filter: { warehouseId?: number }) {
  const api = useApiClient();
  return useInfiniteQuery({
    queryKey: [...KEYS.moves, 'list', filter],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) =>
      unwrap(
        await api.GET('/api/v1/bin-moves', {
          params: { query: { warehouseId: filter.warehouseId, cursor: pageParam, limit: 50 } },
          signal,
        }),
      ),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
  });
}

export function useAdjustments(filter: { warehouseId?: number; status?: AdjustmentStatus }) {
  const api = useApiClient();
  return useInfiniteQuery({
    queryKey: [...KEYS.adjustments, 'list', filter],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) =>
      unwrap(
        await api.GET('/api/v1/adjustments', {
          params: {
            query: {
              warehouseId: filter.warehouseId,
              status: filter.status,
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

export function useAdjustment(id: number) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...KEYS.adjustments, id],
    queryFn: async ({ signal }) =>
      unwrap(await api.GET('/api/v1/adjustments/{id}', { params: { path: { id } }, signal })),
  });
}

/** Mutations; each refreshes what it can change. */
export function useInventoryMutations() {
  const api = useApiClient();
  const queryClient = useQueryClient();
  const invalidate = (...keys: (readonly unknown[])[]) =>
    Promise.all(keys.map((queryKey) => queryClient.invalidateQueries({ queryKey })));
  const binsChanged = () => invalidate(KEYS.bins, KEYS.locations);
  const receiptsChanged = () =>
    invalidate(
      KEYS.receipts,
      KEYS.stock,
      ATTENTION_KEY,
      ['notifications', 'mine'],
      ['pricing'],
      // A priced receipt's edit moves its supplier's balance (ADR-0430).
      ['finance', 'supplier-balances'],
    );
  /** A draft's new copy goes into the cache at once; lists and stock refresh behind it. */
  const receiptLinesChanged = async (receipt: ReceiptDetail) => {
    const key = [...KEYS.receipts, receipt.id];
    await queryClient.cancelQueries({ queryKey: key, exact: true });
    queryClient.setQueryData(key, receipt);
    void invalidate([...KEYS.receipts, 'list'], [...KEYS.receipts, 'pending'], KEYS.stock);
  };
  const adjustmentsChanged = () => invalidate(KEYS.adjustments, KEYS.stock, ATTENTION_KEY);

  return {
    createBin: useMutation({
      mutationFn: async (body: BinCreate) => unwrap(await api.POST('/api/v1/bins', { body })),
      onSuccess: binsChanged,
    }),
    createBinRange: useMutation({
      mutationFn: async (body: BinRangeRequest) =>
        unwrap(await api.POST('/api/v1/bins/bulk', { body })),
      onSuccess: binsChanged,
    }),
    archiveBin: useMutation({
      mutationFn: async (id: number) =>
        unwrap(await api.POST('/api/v1/bins/{id}/archive', { params: { path: { id } } })),
      onSuccess: binsChanged,
    }),
    restoreBin: useMutation({
      mutationFn: async (id: number) =>
        unwrap(await api.POST('/api/v1/bins/{id}/restore', { params: { path: { id } } })),
      onSuccess: binsChanged,
    }),
    deleteBin: useMutation({
      mutationFn: async (id: number) =>
        unwrap(await api.DELETE('/api/v1/bins/{id}', { params: { path: { id } } })),
      onSuccess: binsChanged,
    }),
    setLocation: useMutation({
      mutationFn: async (body: LocationRequest) =>
        unwrap(await api.PUT('/api/v1/product-locations', { body })),
      onSuccess: () => invalidate(KEYS.locations),
    }),
    // ADR-0330: the home's and the halls' levels of one product in one save.
    setLevels: useMutation({
      mutationFn: async (body: {
        productId: number;
        levels: { warehouseId: number; minQty: string | null; maxQty: string | null }[];
      }) => unwrap(await api.PUT('/api/v1/product-locations/levels', { body })),
      onSuccess: () => invalidate(KEYS.locations),
    }),
    setHome: useMutation({
      mutationFn: async (body: { productId: number; warehouseId: number | null }) =>
        unwrap(await api.PUT('/api/v1/product-locations/home', { body })),
      onSuccess: () => invalidate(KEYS.locations),
    }),
    createReceipt: useMutation({
      mutationFn: async ({ key, ...body }: Keyed<ReceiptCreate>) =>
        unwrap(
          await api.POST('/api/v1/receipts', { params: { header: idempotencyKey(key) }, body }),
        ),
      onSuccess: receiptLinesChanged,
    }),
    updateReceipt: useMutation({
      mutationFn: async ({ id, body }: { id: number; body: ReceiptUpdate }) =>
        unwrap(await api.PATCH('/api/v1/receipts/{id}', { params: { path: { id } }, body })),
      onSuccess: receiptLinesChanged,
    }),
    addReceiptLine: useMutation({
      mutationFn: async ({ id, body }: { id: number; body: ReceiptLineRequest }) =>
        unwrap(await api.POST('/api/v1/receipts/{id}/lines', { params: { path: { id } }, body })),
      onSuccess: receiptLinesChanged,
    }),
    updateReceiptLine: useMutation({
      mutationFn: async ({ id, body }: { id: number; body: ReceiptLineUpdate }) =>
        unwrap(await api.PATCH('/api/v1/receipt-lines/{id}', { params: { path: { id } }, body })),
      onSuccess: receiptLinesChanged,
    }),
    setReceiptDiscounts: useMutation({
      mutationFn: async ({ id, discounts }: { id: number; discounts: ReceiptDiscountRequest[] }) =>
        unwrap(
          await api.PUT('/api/v1/receipts/{id}/discounts', {
            params: { path: { id } },
            body: { discounts },
          }),
        ),
      onSuccess: receiptLinesChanged,
    }),
    removeReceiptLine: useMutation({
      mutationFn: async (id: number) =>
        unwrap(await api.DELETE('/api/v1/receipt-lines/{id}', { params: { path: { id } } })),
      onSuccess: receiptLinesChanged,
    }),
    postReceipt: useMutation({
      mutationFn: async ({ id, key }: { id: number; key: string }) =>
        unwrap(
          await api.POST('/api/v1/receipts/{id}/post', {
            params: { path: { id }, header: idempotencyKey(key) },
          }),
        ),
      onSuccess: receiptsChanged,
    }),
    withdrawReceiptConfirmation: useMutation({
      mutationFn: async ({ id, warehouseId }: { id: number; warehouseId: number }) =>
        unwrap(
          await api.DELETE('/api/v1/receipts/{id}/confirmations/{warehouseId}', {
            params: { path: { id, warehouseId } },
          }),
        ),
      onSuccess: receiptLinesChanged,
    }),
    cancelReceipt: useMutation({
      mutationFn: async (id: number) =>
        unwrap(await api.POST('/api/v1/receipts/{id}/cancel', { params: { path: { id } } })),
      onSuccess: receiptsChanged,
    }),
    // ADR-0362: a posted receipt deleted into «Архив», with everything it wrote.
    deleteReceipt: useMutation({
      mutationFn: async ({ id, ...body }: { id: number; reason: string; goodsUsed?: boolean }) =>
        unwrap(await api.POST('/api/v1/receipts/{id}/delete', { params: { path: { id } }, body })),
      onSuccess: () => {
        void invalidate(KEYS.archive);
        return receiptsChanged();
      },
    }),
    // «Архив»: the kept copy of a deleted document, deleted for good.
    deleteArchived: useMutation({
      mutationFn: async (id: number) =>
        unwrap(await api.DELETE('/api/v1/archive/{id}', { params: { path: { id } } })),
      onSuccess: () => invalidate(KEYS.archive),
    }),
    // ADR-0336: a posted receipt edited in place, with a line in its history.
    reviseReceipt: useMutation({
      mutationFn: async ({ id, key, body }: { id: number; key: string; body: ReceiptRevise }) =>
        unwrap(
          await api.POST('/api/v1/receipts/{id}/revise', {
            params: { path: { id }, header: idempotencyKey(key) },
            body,
          }),
        ),
      onSuccess: receiptsChanged,
    }),
    // ADR-0421: awaited goods are here, or are awaited on another day.
    arriveReceipt: useMutation({
      mutationFn: async ({
        id,
        key,
        body,
      }: {
        id: number;
        key: string;
        body: ReceiptArrivalRequest;
      }) =>
        unwrap(
          await api.POST('/api/v1/receipts/{id}/arrive', {
            params: { path: { id }, header: idempotencyKey(key) },
            body,
          }),
        ),
      onSuccess: receiptsChanged,
    }),
    postponeReceipt: useMutation({
      mutationFn: async ({
        id,
        key,
        body,
      }: {
        id: number;
        key: string;
        body: ReceiptPostponeRequest;
      }) =>
        unwrap(
          await api.POST('/api/v1/receipts/{id}/postpone', {
            params: { path: { id }, header: idempotencyKey(key) },
            body,
          }),
        ),
      onSuccess: receiptsChanged,
    }),
    costReceipt: useMutation({
      mutationFn: async ({
        id,
        key,
        body,
      }: {
        id: number;
        key: string;
        body: ReceiptCostRequest;
      }) =>
        unwrap(
          await api.PUT('/api/v1/receipts/{id}/costs', {
            params: { path: { id }, header: idempotencyKey(key) },
            body,
          }),
        ),
      onSuccess: receiptsChanged,
    }),
    createMove: useMutation({
      mutationFn: async ({ key, ...body }: Keyed<BinMoveCreate>) =>
        unwrap(
          await api.POST('/api/v1/bin-moves', { params: { header: idempotencyKey(key) }, body }),
        ),
      onSuccess: () => invalidate(KEYS.moves, KEYS.stock),
    }),
    createAdjustment: useMutation({
      mutationFn: async ({ key, ...body }: Keyed<AdjustmentCreate>) =>
        unwrap(
          await api.POST('/api/v1/adjustments', { params: { header: idempotencyKey(key) }, body }),
        ),
      onSuccess: adjustmentsChanged,
    }),
    updateAdjustment: useMutation({
      mutationFn: async ({
        id,
        body,
      }: {
        id: number;
        body: { reason?: RequestableReason; note?: string | null };
      }) => unwrap(await api.PATCH('/api/v1/adjustments/{id}', { params: { path: { id } }, body })),
      onSuccess: adjustmentsChanged,
    }),
    addAdjustmentLine: useMutation({
      mutationFn: async ({ id, body }: { id: number; body: AdjustmentLineRequest }) =>
        unwrap(
          await api.POST('/api/v1/adjustments/{id}/lines', { params: { path: { id } }, body }),
        ),
      onSuccess: adjustmentsChanged,
    }),
    updateAdjustmentLine: useMutation({
      mutationFn: async ({ id, body }: { id: number; body: { enteredQty?: string } }) =>
        unwrap(
          await api.PATCH('/api/v1/adjustment-lines/{id}', { params: { path: { id } }, body }),
        ),
      onSuccess: adjustmentsChanged,
    }),
    removeAdjustmentLine: useMutation({
      mutationFn: async (id: number) =>
        unwrap(await api.DELETE('/api/v1/adjustment-lines/{id}', { params: { path: { id } } })),
      onSuccess: adjustmentsChanged,
    }),
    adjustmentAction: useMutation({
      mutationFn: async ({ id, action }: { id: number; action: 'submit' | 'return' | 'cancel' }) =>
        unwrap(
          await (action === 'submit'
            ? api.POST('/api/v1/adjustments/{id}/submit', { params: { path: { id } } })
            : action === 'return'
              ? api.POST('/api/v1/adjustments/{id}/return', { params: { path: { id } } })
              : api.POST('/api/v1/adjustments/{id}/cancel', { params: { path: { id } } })),
        ),
      onSuccess: adjustmentsChanged,
    }),
    approveAdjustment: useMutation({
      mutationFn: async ({
        id,
        key,
        costs,
      }: {
        id: number;
        key: string;
        costs: { lineId: number; unitCost: string }[];
      }) =>
        unwrap(
          await api.POST('/api/v1/adjustments/{id}/post', {
            params: { path: { id }, header: idempotencyKey(key) },
            body: { costs },
          }),
        ),
      onSuccess: adjustmentsChanged,
    }),
  };
}

export type TransferSummary = Schemas['TransferSummary'];
export type TransferDetail = Schemas['TransferDetail'];
export type TransferLine = Schemas['TransferLine'];
export type TransferCreate = Schemas['TransferCreateRequest'];
export type TransferCount = Schemas['TransferCount'];
export type TransferCountEntry = Schemas['TransferCountEntry'];
export type TransferRequestDetail = Schemas['TransferRequestDetail'];
export type TransferStatus = TransferDetail['status'];
export type TransferOrigin = TransferDetail['origin'];

export interface TransferFilter {
  warehouseId?: number;
  direction?: 'INCOMING' | 'OUTGOING';
  status?: TransferStatus;
}

export function useTransfers(filter: TransferFilter) {
  const api = useApiClient();
  return useInfiniteQuery({
    queryKey: [...KEYS.transfers, 'list', filter],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) =>
      unwrap(
        await api.GET('/api/v1/transfers', {
          params: {
            query: {
              warehouseId: filter.warehouseId,
              direction: filter.direction,
              status: filter.status,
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

/** One transfer; read again when the window regains focus, as the other side may have moved it on. */
export function useTransfer(id: number) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...KEYS.transfers, id],
    queryFn: async ({ signal }) =>
      unwrap(await api.GET('/api/v1/transfers/{id}', { params: { path: { id } }, signal })),
    refetchOnWindowFocus: true,
  });
}

/** The request a group belongs to (ADR-0116): its other groups, for the links between them. */
export function useTransferRequest(id: number | null) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...KEYS.transfers, 'request', id],
    enabled: id !== null,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/transfer-requests/{id}', {
          params: { path: { id: id ?? 0 } },
          signal,
        }),
      ),
  });
}

/**
 * Transfer mutations; each refreshes the transfers and, when stock moved, the stock pages. The
 * steps refresh after a refusal too: the other side may have shipped, taken back or cancelled.
 */
export function useTransferMutations() {
  const api = useApiClient();
  const queryClient = useQueryClient();
  const changed = (stock = false) =>
    Promise.all(
      [KEYS.transfers, ATTENTION_KEY, ...(stock ? [KEYS.stock] : [])].map((queryKey) =>
        queryClient.invalidateQueries({ queryKey }),
      ),
    );

  return {
    create: useMutation({
      mutationFn: async ({ key, ...body }: Keyed<TransferCreate>) =>
        unwrap(
          await api.POST('/api/v1/transfers', { params: { header: idempotencyKey(key) }, body }),
        ),
      onSuccess: () => changed(),
    }),
    addLine: useMutation({
      mutationFn: async ({
        id,
        body,
      }: {
        id: number;
        body: { productUnitId: number; qty: string };
      }) =>
        unwrap(await api.POST('/api/v1/transfers/{id}/lines', { params: { path: { id } }, body })),
      onSuccess: () => changed(),
    }),
    updateLine: useMutation({
      mutationFn: async ({ id, body }: { id: number; body: { qty?: string } }) =>
        unwrap(await api.PATCH('/api/v1/transfer-lines/{id}', { params: { path: { id } }, body })),
      onSuccess: () => changed(),
    }),
    removeLine: useMutation({
      mutationFn: async (id: number) =>
        unwrap(await api.DELETE('/api/v1/transfer-lines/{id}', { params: { path: { id } } })),
      onSuccess: () => changed(),
    }),
    request: useMutation({
      mutationFn: async (id: number) =>
        unwrap(await api.POST('/api/v1/transfers/{id}/request', { params: { path: { id } } })),
      onSettled: () => changed(),
    }),
    /** ADR-0046: the destination takes a sent request back to edit it. */
    reopen: useMutation({
      mutationFn: async (id: number) =>
        unwrap(await api.POST('/api/v1/transfers/{id}/reopen', { params: { path: { id } } })),
      onSettled: () => changed(),
    }),
    ship: useMutation({
      mutationFn: async ({ id, key, lines }: { id: number; key: string; lines: TransferCount[] }) =>
        unwrap(
          await api.POST('/api/v1/transfers/{id}/ship', {
            params: { path: { id }, header: idempotencyKey(key) },
            body: { lines },
          }),
        ),
      onSettled: () => changed(true),
    }),
    receive: useMutation({
      mutationFn: async ({ id, key, lines }: { id: number; key: string; lines: TransferCount[] }) =>
        unwrap(
          await api.POST('/api/v1/transfers/{id}/receive', {
            params: { path: { id }, header: idempotencyKey(key) },
            body: { lines },
          }),
        ),
      onSettled: () => changed(true),
    }),
    /** ADR-0116 #4: the destination's counts on a shipped request, saved as they are typed. */
    saveCounts: useMutation({
      mutationFn: async ({ id, entries }: { id: number; entries: TransferCountEntry[] }) =>
        unwrap(
          await api.PUT('/api/v1/transfers/{id}/counts', {
            params: { path: { id } },
            body: { entries },
          }),
        ),
      onSettled: () => changed(),
    }),
    /** ADR-0116 #5: a product found at the destination that was not asked for. */
    addCountLine: useMutation({
      mutationFn: async ({
        id,
        key,
        body,
      }: {
        id: number;
        key: string;
        body: { productId: number; productUnitId: number; qty: string };
      }) =>
        unwrap(
          await api.POST('/api/v1/transfers/{id}/count-lines', {
            params: { path: { id }, header: idempotencyKey(key) },
            body,
          }),
        ),
      onSettled: () => changed(),
    }),
    finishCount: useMutation({
      mutationFn: async (id: number) =>
        unwrap(await api.POST('/api/v1/transfers/{id}/finish-count', { params: { path: { id } } })),
      onSettled: () => changed(),
    }),
    returnCount: useMutation({
      mutationFn: async ({ id, reason }: { id: number; reason: string }) =>
        unwrap(
          await api.POST('/api/v1/transfers/{id}/return-count', {
            params: { path: { id } },
            body: { reason },
          }),
        ),
      onSettled: () => changed(),
    }),
    /** ADR-0116 #6: the source confirms the destination's count; the ledger moves here. */
    confirm: useMutation({
      mutationFn: async ({ id, key }: { id: number; key: string }) =>
        unwrap(
          await api.POST('/api/v1/transfers/{id}/confirm', {
            params: { path: { id }, header: idempotencyKey(key) },
          }),
        ),
      onSettled: () => changed(true),
    }),
    cancel: useMutation({
      mutationFn: async ({ id, reason }: { id: number; reason?: string }) =>
        unwrap(
          await api.POST('/api/v1/transfers/{id}/cancel', {
            params: { path: { id } },
            body: reason ? { reason } : {},
          }),
        ),
      onSettled: () => changed(),
    }),
  };
}

export type StocktakeSummary = Schemas['StocktakeSummary'];
export type StocktakeDetail = Schemas['StocktakeDetail'];
export type StocktakeBin = Schemas['StocktakeBin'];
export type StocktakeLine = Schemas['StocktakeLine'];
export type StocktakeLinePage = Schemas['StocktakeLinePage'];
export type StocktakeStatus = StocktakeDetail['status'];
export type StocktakeCreate = Schemas['StocktakeCreateRequest'];
export type StocktakeScanResult = Schemas['StocktakeScanResult'];
export type StocktakeCountEntry = Schemas['StocktakeCountEntry'];
export type StocktakeBinPreview = Schemas['StocktakeBinPreview'];

export interface StocktakeFilter {
  warehouseId?: number;
  status?: StocktakeStatus;
}

export function useStocktakes(filter: StocktakeFilter) {
  const api = useApiClient();
  return useInfiniteQuery({
    queryKey: [...KEYS.stocktakes, 'list', filter],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) =>
      unwrap(
        await api.GET('/api/v1/stocktakes', {
          params: {
            query: {
              warehouseId: filter.warehouseId,
              status: filter.status,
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

/** One stocktake with its bins; fresh again whenever the counter comes back to the page. */
export function useStocktake(id: number) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...KEYS.stocktakes, id],
    refetchOnWindowFocus: true,
    queryFn: async ({ signal }) =>
      unwrap(await api.GET('/api/v1/stocktakes/{id}', { params: { path: { id } }, signal })),
  });
}

/**
 * The lines of one bin, at most 200 (a shelf holds far fewer). Counters receive only what a person
 * counted there (ADR-0038).
 */
export function useStocktakeBinLines(id: number, binId: number | undefined) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...KEYS.stocktakes, id, 'bin-lines', binId],
    enabled: binId !== undefined,
    refetchOnWindowFocus: true,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/stocktakes/{id}/lines', {
          params: { path: { id }, query: { binId, limit: 200 } },
          signal,
        }),
      ),
  });
}

/** Lines across bins for an approver's review, 100 at a time. */
export function useStocktakeLines(id: number, differences: boolean, enabled: boolean) {
  const api = useApiClient();
  return useInfiniteQuery({
    queryKey: [...KEYS.stocktakes, id, 'lines', differences],
    enabled,
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) =>
      unwrap(
        await api.GET('/api/v1/stocktakes/{id}/lines', {
          params: { path: { id }, query: { differences, cursor: pageParam, limit: 100 } },
          signal,
        }),
      ),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
  });
}

/** What a code prefix or «every bin» would count; off until the form names one. */
export function useStocktakeBinPreview(filter: {
  warehouseId?: number;
  prefix?: string;
  all?: boolean;
}) {
  const api = useApiClient();
  const { warehouseId, prefix, all } = filter;
  return useQuery({
    queryKey: [...KEYS.stocktakes, 'bin-preview', filter],
    enabled: warehouseId !== undefined && (Boolean(prefix) || all === true),
    retry: false,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/stocktakes/bin-preview', {
          params: { query: { warehouseId: warehouseId ?? 0, prefix: prefix || undefined, all } },
          signal,
        }),
      ),
  });
}

/** A counted line into the cached bin it belongs to (scans update the page without a refetch). */
function putStocktakeLine(queryClient: QueryClient, id: number, line: StocktakeLine) {
  queryClient.setQueryData<StocktakeLinePage>(
    [...KEYS.stocktakes, id, 'bin-lines', line.binId],
    (old) => {
      if (!old) return old;
      const at = old.data.findIndex((row) => row.id === line.id);
      if (at === -1) return { ...old, data: [...old.data, line] };
      return { ...old, data: old.data.map((row) => (row.id === line.id ? line : row)) };
    },
  );
}

/** A bin's progress into the cached stocktake. */
function putStocktakeBin(queryClient: QueryClient, id: number, bin: StocktakeBin) {
  queryClient.setQueryData<StocktakeDetail>([...KEYS.stocktakes, id], (old) => {
    if (!old) return old;
    const bins = old.bins.map((row) => (row.id === bin.id ? bin : row));
    return { ...old, bins, countedCount: bins.reduce((sum, row) => sum + row.countedCount, 0) };
  });
}

/** Stocktake mutations; a scan updates the cache itself, the other steps refetch. */
export function useStocktakeMutations() {
  const api = useApiClient();
  const queryClient = useQueryClient();
  // Every step may change the approvers' count on the home page.
  const invalidate = (...keys: (readonly unknown[])[]) =>
    Promise.all(
      [...keys, ATTENTION_KEY].map((queryKey) => queryClient.invalidateQueries({ queryKey })),
    );
  // Starting, cancelling and approving lock or free bins; approving also changes stock.
  const binsChanged = () => invalidate(KEYS.stocktakes, KEYS.bins);

  return {
    create: useMutation({
      mutationFn: async ({ key, ...body }: Keyed<StocktakeCreate>) =>
        unwrap(
          await api.POST('/api/v1/stocktakes', { params: { header: idempotencyKey(key) }, body }),
        ),
      onSuccess: () => invalidate(KEYS.stocktakes),
    }),
    start: useMutation({
      mutationFn: async (id: number) =>
        unwrap(await api.POST('/api/v1/stocktakes/{id}/start', { params: { path: { id } } })),
      onSuccess: binsChanged,
    }),
    scan: useMutation({
      mutationFn: async ({
        id,
        key,
        ...body
      }: {
        id: number;
        key: string;
        binId: number;
        productUnitId: number;
        qty: string;
      }) =>
        unwrap(
          await api.POST('/api/v1/stocktakes/{id}/scan', {
            params: { path: { id }, header: idempotencyKey(key) },
            body,
          }),
        ),
      onSuccess: (result, { id }) => {
        putStocktakeLine(queryClient, id, result.line);
        putStocktakeBin(queryClient, id, result.bin);
      },
    }),
    setCount: useMutation({
      mutationFn: async ({ id, ...entry }: { id: number } & StocktakeCountEntry) =>
        unwrap(
          await api.POST('/api/v1/stocktakes/{id}/counts', {
            params: { path: { id } },
            body: { entries: [entry] },
          }),
        ),
      onSuccess: (result, { id }) => {
        for (const line of result.lines) putStocktakeLine(queryClient, id, line);
        return queryClient.invalidateQueries({ queryKey: [...KEYS.stocktakes, id], exact: true });
      },
      // A count changed meanwhile: show the stored one again.
      onError: (_error, { id, binId }) =>
        queryClient.invalidateQueries({ queryKey: [...KEYS.stocktakes, id, 'bin-lines', binId] }),
    }),
    finishBin: useMutation({
      mutationFn: async ({ id, binId }: { id: number; binId: number }) =>
        unwrap(
          await api.POST('/api/v1/stocktakes/{id}/bins/{binId}/finish', {
            params: { path: { id, binId } },
          }),
        ),
      onSuccess: (bin, { id }) => {
        putStocktakeBin(queryClient, id, bin);
        return queryClient.invalidateQueries({
          queryKey: [...KEYS.stocktakes, id, 'bin-lines', bin.id],
        });
      },
    }),
    review: useMutation({
      mutationFn: async (id: number) =>
        unwrap(await api.POST('/api/v1/stocktakes/{id}/review', { params: { path: { id } } })),
      onSuccess: () => invalidate(KEYS.stocktakes),
    }),
    recount: useMutation({
      mutationFn: async ({ id, binIds }: { id: number; binIds: number[] }) =>
        unwrap(
          await api.POST('/api/v1/stocktakes/{id}/recount', {
            params: { path: { id } },
            body: { binIds },
          }),
        ),
      onSuccess: () => invalidate(KEYS.stocktakes),
    }),
    approve: useMutation({
      mutationFn: async ({
        id,
        key,
        costs,
      }: {
        id: number;
        key: string;
        costs: { lineId: number; unitCost: string }[];
      }) =>
        unwrap(
          await api.POST('/api/v1/stocktakes/{id}/approve', {
            params: { path: { id }, header: idempotencyKey(key) },
            body: { costs },
          }),
        ),
      onSuccess: () => invalidate(KEYS.stocktakes, KEYS.bins, KEYS.stock),
    }),
    cancel: useMutation({
      mutationFn: async (id: number) =>
        unwrap(await api.POST('/api/v1/stocktakes/{id}/cancel', { params: { path: { id } } })),
      onSuccess: binsChanged,
    }),
  };
}

// -------------------------------------------------------------------------------------------
// Goods issues (GI-, ADR-0081)

export type IssueSummary = Schemas['IssueSummary'];
export type IssueDetail = Schemas['IssueDetail'];
export type IssueLine = Schemas['IssueLine'];
export type IssueCreate = Schemas['IssueCreateRequest'];
export type IssueUpdate = Schemas['IssueUpdateRequest'];
export type IssueLineRequest = Schemas['IssueLineRequest'];
export type IssueLineUpdate = Schemas['IssueLineUpdateRequest'];
export type IssueRecipient = Schemas['IssueRecipientRequest'];
export type IssueRecipientKind = IssueDetail['recipientKind'];
export type IssueStatus = IssueDetail['status'];
export type IssueExpenseType = Schemas['IssueExpenseType'];
export type IssueWarehouse = Schemas['IssueWarehouse'];
export type IssueConfirmation = Schemas['IssueConfirmation'];
export type UserLookup = Schemas['UserLookup'];
export type CustomerLookup = Schemas['CustomerLookup'];

export interface IssueFilter {
  warehouseId?: number;
  status?: IssueStatus;
  expenseTypeId?: number;
  q?: string;
  /** The keeper's work: sent issues with a line of theirs still to confirm (ADR-0117). */
  pending?: boolean;
}

export function useIssues(filter: IssueFilter) {
  const api = useApiClient();
  return useInfiniteQuery({
    queryKey: [...KEYS.issues, 'list', filter],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) =>
      unwrap(
        await api.GET('/api/v1/issues', {
          params: {
            query: {
              warehouseId: filter.warehouseId,
              status: filter.status,
              expenseTypeId: filter.expenseTypeId,
              q: filter.q || undefined,
              pending: filter.pending || undefined,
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

/** One issue; `enabled: false` while the page is a new issue that does not exist yet. */
export function useIssue(id: number, enabled = true) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...KEYS.issues, id],
    enabled,
    queryFn: async ({ signal }) =>
      unwrap(await api.GET('/api/v1/issues/{id}', { params: { path: { id } }, signal })),
  });
}

/** The latest copy of an issue in the cache, read when a queued scan runs (like receipts). */
export function useIssueSnapshot(): (id: number) => IssueDetail | undefined {
  const queryClient = useQueryClient();
  return useCallback(
    (id: number) => queryClient.getQueryData<IssueDetail>([...KEYS.issues, id]),
    [queryClient],
  );
}

/** Every expense type, retired ones too (an old issue still names its type). */
export function useIssueExpenseTypes() {
  const api = useApiClient();
  return useQuery({
    queryKey: KEYS.expenseTypes,
    staleTime: 5 * 60_000,
    queryFn: async ({ signal }) =>
      unwrap(await api.GET('/api/v1/issues/expense-types', { signal })),
  });
}

/** The chart accounts an issue may be booked to (ADR-0327), for the issue's maker. */
export function useIssueAccounts(enabled: boolean) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...KEYS.expenseTypes, 'accounts'],
    enabled,
    staleTime: 5 * 60_000,
    queryFn: async ({ signal }) => unwrap(await api.GET('/api/v1/issues/accounts', { signal })),
  });
}

/** Active staff by name, for an issue's recipient (ADR-0081). */
export function useUserLookup(q: string, enabled: boolean) {
  const api = useApiClient();
  return useQuery({
    queryKey: ['identity', 'users', 'lookup', q],
    enabled,
    placeholderData: keepPreviousData,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/users/lookup', {
          params: { query: { q: q || undefined } },
          signal,
        }),
      ),
  });
}

/** Active customers by name or code, for anyone signed in (ADR-0081 #6). */
export function useCustomerLookup(q: string, enabled: boolean) {
  const api = useApiClient();
  return useQuery({
    queryKey: ['partners', 'customers', 'lookup', q],
    enabled,
    placeholderData: keepPreviousData,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/customers/lookup', {
          params: { query: { q: q || undefined } },
          signal,
        }),
      ),
  });
}

export function useIssueMutations() {
  const api = useApiClient();
  const queryClient = useQueryClient();
  const invalidate = (...keys: (readonly unknown[])[]) =>
    Promise.all(keys.map((queryKey) => queryClient.invalidateQueries({ queryKey })));
  const issuesChanged = () => invalidate(KEYS.issues, KEYS.stock);
  /** A draft's new copy goes into the cache at once; the list refreshes behind it. */
  const issueChanged = async (issue: IssueDetail) => {
    const key = [...KEYS.issues, issue.id];
    await queryClient.cancelQueries({ queryKey: key, exact: true });
    queryClient.setQueryData(key, issue);
    void invalidate([...KEYS.issues, 'list']);
  };
  const typesChanged = () => invalidate(KEYS.expenseTypes);

  return {
    create: useMutation({
      mutationFn: async ({ key, ...body }: Keyed<IssueCreate>) =>
        unwrap(await api.POST('/api/v1/issues', { params: { header: idempotencyKey(key) }, body })),
      onSuccess: issueChanged,
    }),
    update: useMutation({
      mutationFn: async ({ id, body }: { id: number; body: IssueUpdate }) =>
        unwrap(await api.PATCH('/api/v1/issues/{id}', { params: { path: { id } }, body })),
      onSuccess: issueChanged,
    }),
    addLine: useMutation({
      mutationFn: async ({ id, body }: { id: number; body: IssueLineRequest }) =>
        unwrap(await api.POST('/api/v1/issues/{id}/lines', { params: { path: { id } }, body })),
      onSuccess: issueChanged,
    }),
    updateLine: useMutation({
      mutationFn: async ({ id, body }: { id: number; body: IssueLineUpdate }) =>
        unwrap(await api.PATCH('/api/v1/issue-lines/{id}', { params: { path: { id } }, body })),
      onSuccess: issueChanged,
    }),
    removeLine: useMutation({
      mutationFn: async (id: number) =>
        unwrap(await api.DELETE('/api/v1/issue-lines/{id}', { params: { path: { id } } })),
      onSuccess: issueChanged,
    }),
    /** The accountant's send (ADR-0117 #1): DRAFT / RETURNED → SENT. */
    send: useMutation({
      mutationFn: async ({ id, key }: { id: number; key: string }) =>
        unwrap(
          await api.POST('/api/v1/issues/{id}/send', {
            params: { path: { id }, header: idempotencyKey(key) },
          }),
        ),
      onSuccess: issueChanged,
    }),
    /** The maker posts the issue at once, every warehouse of it (ADR-0327). */
    post: useMutation({
      mutationFn: async ({ id, key }: { id: number; key: string }) =>
        unwrap(
          await api.POST('/api/v1/issues/{id}/post', {
            params: { path: { id }, header: idempotencyKey(key) },
          }),
        ),
      onSuccess: async (issue) => {
        queryClient.setQueryData([...KEYS.issues, issue.id], issue);
        await issuesChanged();
      },
    }),
    /** The keeper's confirmation of their warehouses: those parts leave at once. */
    confirm: useMutation({
      mutationFn: async ({ id, key }: { id: number; key: string }) =>
        unwrap(
          await api.POST('/api/v1/issues/{id}/confirm', {
            params: { path: { id }, header: idempotencyKey(key) },
          }),
        ),
      onSuccess: async (issue) => {
        queryClient.setQueryData([...KEYS.issues, issue.id], issue);
        await issuesChanged();
      },
    }),
    /** The keeper sends the issue back to the accountant with a note. */
    returnIssue: useMutation({
      mutationFn: async ({ id, note }: { id: number; note: string }) =>
        unwrap(
          await api.POST('/api/v1/issues/{id}/return', {
            params: { path: { id } },
            body: { note },
          }),
        ),
      onSuccess: issueChanged,
    }),
    /** A correction of a posted issue: a child draft with the parent's lines (ADR-0117 #5). */
    /** ADR-0335: a posted issue edited in place, the whole new content at once. */
    revise: useMutation({
      mutationFn: async ({ id, key, body }: { id: number; key: string; body: IssueRevise }) =>
        unwrap(
          await api.POST('/api/v1/issues/{id}/revise', {
            params: { path: { id }, header: idempotencyKey(key) },
            body,
          }),
        ),
      onSuccess: async (issue) => {
        await issueChanged(issue);
        await invalidate(KEYS.stock);
      },
    }),
    createCorrection: useMutation({
      mutationFn: async ({ id, key }: { id: number; key: string }) =>
        unwrap(
          await api.POST('/api/v1/issues/{id}/corrections', {
            params: { path: { id }, header: idempotencyKey(key) },
          }),
        ),
      onSuccess: async (child) => {
        await issueChanged(child);
        await invalidate(KEYS.issues);
      },
    }),
    /** The keeper's tick on a line of their warehouse. */
    checkLine: useMutation({
      mutationFn: async ({ id, checked }: { id: number; checked: boolean }) =>
        unwrap(
          await api.PATCH('/api/v1/issue-lines/{id}/check', {
            params: { path: { id } },
            body: { checked },
          }),
        ),
      onSuccess: issueChanged,
    }),
    /** The keeper names the shelf a line leaves from (a scanned label). */
    setLineBin: useMutation({
      mutationFn: async ({ id, binId }: { id: number; binId: number }) =>
        unwrap(
          await api.PATCH('/api/v1/issue-lines/{id}/bin', {
            params: { path: { id } },
            body: { binId },
          }),
        ),
      onSuccess: issueChanged,
    }),
    cancel: useMutation({
      mutationFn: async (id: number) =>
        unwrap(await api.POST('/api/v1/issues/{id}/cancel', { params: { path: { id } } })),
      onSuccess: issuesChanged,
    }),
    createType: useMutation({
      mutationFn: async (name: string) =>
        unwrap(await api.POST('/api/v1/issues/expense-types', { body: { name } })),
      onSuccess: typesChanged,
    }),
    updateType: useMutation({
      mutationFn: async ({
        id,
        body,
      }: {
        id: number;
        body: Schemas['IssueExpenseTypeUpdateRequest'];
      }) =>
        unwrap(
          await api.PATCH('/api/v1/issues/expense-types/{id}', { params: { path: { id } }, body }),
        ),
      onSuccess: typesChanged,
    }),
  };
}
