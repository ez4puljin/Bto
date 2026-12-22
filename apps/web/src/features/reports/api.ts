import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { type components, idempotencyKey, type paths } from '@tugeel/api-client';
import { useApiClient } from '@/app/api-client-context';
import { unwrap } from '@/lib/problem';

/** A report's body as its route answers it (named by route: the schema names may change). */
type Body<P extends keyof paths> = paths[P] extends {
  get: { responses: { 200: { content: { 'application/json': infer T } } } };
}
  ? T
  : never;

export type Dashboard = Body<'/api/v1/reports/dashboard'>;
export type DashboardCategory = Dashboard['categories'][number];
export type Aging = Body<'/api/v1/reports/aging'>;
export type AgingRow = Aging['rows'][number];
export type AgingItems = Body<'/api/v1/reports/aging/{partyId}/items'>;
export type ProfitReport = Body<'/api/v1/reports/profit'>;
export type ProfitRow = ProfitReport['rows'][number];
export type SalesDocuments = Body<'/api/v1/reports/sales-documents'>;
export type SalesDocument = SalesDocuments['rows'][number];
export type StockReport = Body<'/api/v1/reports/stock'>;
export type StockReportRow = StockReport['rows'][number];
export type SupplierReport = Body<'/api/v1/reports/suppliers'>;
export type SupplierReportRow = SupplierReport['rows'][number];
export type SupplierEntries = Body<'/api/v1/reports/suppliers/{partyId}/entries'>;
export type ReportRefreshState = Body<'/api/v1/reports/refresh-state'>;
export type ProfitBoard = Body<'/api/v1/reports/profit-board'>;
export type ProfitBoardRow = ProfitBoard['breakdowns']['supplier']['rows'][number];
export type ProfitBoardBreakdown = ProfitBoard['breakdowns']['supplier'];
export type ProfitBoardProducts = Body<'/api/v1/reports/profit-board/products'>;
export type ProfitBoardExpenses = NonNullable<ProfitBoard['expenses']>;
export type ProfitBoardVatWaived = NonNullable<ProfitBoard['vatWaived']>;
export type ProfitBoardExpenseRow = ProfitBoardExpenses['rows'][number];
export type ProfitBoardExpenseEntries = Body<'/api/v1/reports/profit-board/expense-entries'>;
/** What the entries behind the expenses are asked for: a row of the tree, or the branch-less lines. */
export interface ProfitBoardExpenseTarget {
  kind: ProfitBoardExpenseRow['kind'] | 'COMMON';
  id: number | null;
}

export type SettlementGroup = NonNullable<AgingRow['settlementGroup']>;
export type ProfitGrouping = ProfitReport['by'];
export type SalesSource = 'ALL' | 'WHOLESALE' | 'POS';
export type StockFilterKind = 'ALL' | 'SLOW' | 'LOW';
export type SlowDays = 30 | 60 | 90 | 180;

export const PROFIT_GROUPINGS = ['customer', 'product', 'category', 'rep'] as const;
export const SALES_SOURCES = ['ALL', 'WHOLESALE', 'POS'] as const;
export const STOCK_FILTERS = ['ALL', 'SLOW', 'LOW'] as const;
export const SLOW_DAYS = [30, 60, 90, 180] as const;

/** Every query of the management reports (ADR-0108) lives under this key; «Шинэчлэх» refetches them. */
const REPORTS = ['reports'] as const;

export interface AgingFilter {
  settlementGroup?: SettlementGroup;
  q?: string;
  overdueOnly?: boolean;
}

/** What narrows the sales figures: the profit report and its documents share it. */
export interface SalesFilter {
  from: string;
  to: string;
  source?: SalesSource;
  customerId?: number;
  productId?: number;
  categoryId?: number;
  repUserId?: number;
  app?: boolean;
}

export interface StockFilter {
  slowDays: SlowDays;
  filter: StockFilterKind;
  q?: string;
  warehouseId?: number;
  categoryId?: number;
}

export interface SupplierFilter {
  from: string;
  to: string;
  q?: string;
  /** «Хөнгөлөлтийг задалж харуулах» (ADR-0234): receipts before their discounts. */
  splitDiscounts?: boolean;
}

/** The query string of a sales filter: only what narrows (a default source, no app flag). */
function salesQuery(filter: SalesFilter) {
  return {
    from: filter.from,
    to: filter.to,
    ...(filter.source && filter.source !== 'ALL' ? { source: filter.source } : {}),
    ...(filter.customerId ? { customerId: filter.customerId } : {}),
    ...(filter.productId ? { productId: filter.productId } : {}),
    ...(filter.categoryId ? { categoryId: filter.categoryId } : {}),
    ...(filter.repUserId ? { repUserId: filter.repUserId } : {}),
    ...(filter.app ? { app: true } : {}),
  };
}

function agingQuery(filter: AgingFilter) {
  return {
    ...(filter.settlementGroup ? { settlementGroup: filter.settlementGroup } : {}),
    ...(filter.q ? { q: filter.q } : {}),
    ...(filter.overdueOnly ? { overdueOnly: true } : {}),
  };
}

function stockQuery(filter: StockFilter) {
  return {
    slowDays: filter.slowDays,
    filter: filter.filter,
    ...(filter.q ? { q: filter.q } : {}),
    ...(filter.warehouseId ? { warehouseId: filter.warehouseId } : {}),
    ...(filter.categoryId ? { categoryId: filter.categoryId } : {}),
  };
}

function supplierQuery(filter: SupplierFilter) {
  return {
    from: filter.from,
    to: filter.to,
    ...(filter.q ? { q: filter.q } : {}),
    ...(filter.splitDiscounts ? { splitDiscounts: true } : {}),
  };
}

/** «Ашгийн самбар»'s period and filters (ADR-0237). */
export interface ProfitBoardFilter {
  kind: 'month' | 'quarter' | 'year';
  period: string;
  branchId?: number;
  source?: SalesSource;
}

export type ProfitBoardDimension = keyof ProfitBoard['breakdowns'];

function boardQuery(filter: ProfitBoardFilter) {
  return {
    kind: filter.kind,
    period: filter.period,
    ...(filter.branchId ? { branchId: filter.branchId } : {}),
    ...(filter.source && filter.source !== 'ALL' ? { source: filter.source } : {}),
  };
}

/** When the daily totals were last rebuilt. */
export function useRefreshState() {
  const api = useApiClient();
  return useQuery({
    queryKey: [...REPORTS, 'refresh-state'],
    queryFn: async ({ signal }) =>
      unwrap(await api.GET('/api/v1/reports/refresh-state', { signal })),
  });
}

/** «Шинэчлэх»: rebuilds the daily totals (the server skips it within a minute), then refetches. */
export function useRefreshReports() {
  const api = useApiClient();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async () => unwrap(await api.POST('/api/v1/reports/refresh')),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: REPORTS }),
  });
}

export function useDashboard(month: string | null) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...REPORTS, 'dashboard', month],
    enabled: month !== null,
    placeholderData: keepPreviousData,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/reports/dashboard', {
          params: { query: month ? { month } : {} },
          signal,
        }),
      ),
  });
}

export function useProfitBoard(filter: ProfitBoardFilter | null) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...REPORTS, 'profit-board', filter],
    enabled: filter !== null,
    placeholderData: keepPreviousData,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/reports/profit-board', {
          params: { query: boardQuery(filter ?? { kind: 'month', period: '' }) },
          signal,
        }),
      ),
  });
}

/** The products behind one row of the board's breakdowns. */
export function useProfitBoardProducts(
  filter: ProfitBoardFilter,
  row: {
    dimension: ProfitBoardDimension;
    kind: ProfitBoardRow['kind'];
    id: number | null;
    own: boolean;
  } | null,
) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...REPORTS, 'profit-board-products', filter, row],
    enabled: row !== null,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/reports/profit-board/products', {
          params: {
            query: {
              ...boardQuery(filter),
              dimension: row?.dimension ?? 'supplier',
              rowKind: row?.kind ?? 'NONE',
              ...(row?.id ? { id: row.id } : {}),
              ...(row?.own ? { own: true } : {}),
            },
          },
          signal,
        }),
      ),
  });
}

export function useAging(filter: AgingFilter) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...REPORTS, 'aging', filter],
    placeholderData: keepPreviousData,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/reports/aging', { params: { query: agingQuery(filter) }, signal }),
      ),
  });
}

export function useAgingItems(partyId: number | null) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...REPORTS, 'aging-items', partyId],
    enabled: partyId !== null,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/reports/aging/{partyId}/items', {
          params: { path: { partyId: partyId ?? 0 } },
          signal,
        }),
      ),
  });
}

export function useProfit(by: ProfitGrouping, filter: SalesFilter | null) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...REPORTS, 'profit', by, filter],
    enabled: filter !== null,
    placeholderData: keepPreviousData,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/reports/profit', {
          params: { query: { by, ...salesQuery(filter ?? { from: '', to: '' }) } },
          signal,
        }),
      ),
  });
}

export function useSalesDocuments(filter: SalesFilter | null) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...REPORTS, 'sales-documents', filter],
    enabled: filter !== null,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/reports/sales-documents', {
          params: { query: salesQuery(filter ?? { from: '', to: '' }) },
          signal,
        }),
      ),
  });
}

/** The stock report a page («Цааш үзэх») at a time. */
export function useStockReport(filter: StockFilter) {
  const api = useApiClient();
  return useInfiniteQuery({
    queryKey: [...REPORTS, 'stock', filter],
    initialPageParam: 0,
    queryFn: async ({ pageParam, signal }) =>
      unwrap(
        await api.GET('/api/v1/reports/stock', {
          params: { query: { ...stockQuery(filter), offset: pageParam, limit: 200 } },
          signal,
        }),
      ),
    getNextPageParam: (page) => page.nextOffset ?? undefined,
    placeholderData: keepPreviousData,
  });
}

/** The first 500 rows of the stock report, for paper. */
export function useStockPrint(filter: StockFilter) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...REPORTS, 'stock-print', filter],
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/reports/stock', {
          params: { query: { ...stockQuery(filter), limit: 500 } },
          signal,
        }),
      ),
  });
}

export function useSupplierReport(filter: SupplierFilter | null) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...REPORTS, 'suppliers', filter],
    enabled: filter !== null,
    placeholderData: keepPreviousData,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/reports/suppliers', {
          params: { query: supplierQuery(filter ?? { from: '', to: '' }) },
          signal,
        }),
      ),
  });
}

export function useSupplierEntries(
  partyId: number | null,
  range: { from: string; to: string },
  splitDiscounts = false,
) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...REPORTS, 'supplier-entries', partyId, range, splitDiscounts],
    enabled: partyId !== null,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/reports/suppliers/{partyId}/entries', {
          params: {
            path: { partyId: partyId ?? 0 },
            query: { ...range, ...(splitDiscounts ? { splitDiscounts: true } : {}) },
          },
          signal,
        }),
      ),
  });
}

/** The Excel copies of the reports, downloaded as files. */
export function useReportDownloads() {
  const api = useApiClient();
  return {
    dashboard: useMutation({
      mutationFn: async (month: string): Promise<Blob> =>
        unwrap(
          await api.GET('/api/v1/reports/dashboard.xlsx', {
            params: { query: { month } },
            parseAs: 'blob',
          }),
        ),
    }),
    aging: useMutation({
      mutationFn: async (filter: AgingFilter): Promise<Blob> =>
        unwrap(
          await api.GET('/api/v1/reports/aging.xlsx', {
            params: { query: agingQuery(filter) },
            parseAs: 'blob',
          }),
        ),
    }),
    profit: useMutation({
      mutationFn: async ({
        by,
        filter,
      }: {
        by: ProfitGrouping;
        filter: SalesFilter;
      }): Promise<Blob> =>
        unwrap(
          await api.GET('/api/v1/reports/profit.xlsx', {
            params: { query: { by, ...salesQuery(filter) } },
            parseAs: 'blob',
          }),
        ),
    }),
    stock: useMutation({
      mutationFn: async (filter: StockFilter): Promise<Blob> =>
        unwrap(
          await api.GET('/api/v1/reports/stock.xlsx', {
            params: { query: stockQuery(filter) },
            parseAs: 'blob',
          }),
        ),
    }),
    suppliers: useMutation({
      mutationFn: async (filter: SupplierFilter): Promise<Blob> =>
        unwrap(
          await api.GET('/api/v1/reports/suppliers.xlsx', {
            params: { query: supplierQuery(filter) },
            parseAs: 'blob',
          }),
        ),
    }),
  };
}

/** The journal lines behind one row of the board's operating expenses (ADR-0238). */
export function useProfitBoardExpenseEntries(
  filter: ProfitBoardFilter,
  row: ProfitBoardExpenseTarget | null,
) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...REPORTS, 'profit-board-expense-entries', filter, row],
    enabled: row !== null,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/reports/profit-board/expense-entries', {
          params: {
            query: {
              kind: filter.kind,
              period: filter.period,
              ...(filter.branchId ? { branchId: filter.branchId } : {}),
              rowKind: row?.kind ?? 'NONE',
              ...(row?.id ? { id: row.id } : {}),
            },
          },
          signal,
        }),
      ),
  });
}

export type PriceGainReport = Body<'/api/v1/reports/price-gain'>;
export type PriceGainRow = PriceGainReport['rows'][number];
export type PriceGainSales = Body<'/api/v1/reports/price-gain/{productId}/sales'>;
export type PriceGainSale = PriceGainSales['data'][number];

export interface PriceGainFilter {
  from: string;
  to: string;
  q?: string;
}

/** «Хуучин үнийн ашиг» (ADR-0267): the gain of selling earlier, cheaper stock at the new price. */
export function usePriceGain(filter: PriceGainFilter | null) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...REPORTS, 'price-gain', filter],
    enabled: filter !== null,
    placeholderData: keepPreviousData,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/reports/price-gain', {
          params: {
            query: {
              from: filter?.from ?? '',
              to: filter?.to ?? '',
              ...(filter?.q ? { q: filter.q } : {}),
            },
          },
          signal,
        }),
      ),
  });
}

/** One product's sales behind its price-gain row. */
export function usePriceGainSales(productId: number | null, range: { from: string; to: string }) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...REPORTS, 'price-gain-sales', productId, range],
    enabled: productId !== null,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/reports/price-gain/{productId}/sales', {
          params: { path: { productId: productId ?? 0 }, query: range },
          signal,
        }),
      ),
  });
}

export type SupplierSalesReport = Body<'/api/v1/reports/supplier-sales'>;
export type SupplierSalesProduct = SupplierSalesReport['repProducts'][number];
export type SupplierSalesDocument = SupplierSalesReport['repDocuments'][number];

export interface SupplierSalesFilter {
  from: string;
  to: string;
  supplierId?: number | undefined;
  repUserId?: number | undefined;
}

/** «Милко нийлүүлэгч» (owner 2026-12-21): one supplier's rep, its products sold, its halls. */
export function useSupplierSales(filter: SupplierSalesFilter | null) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...REPORTS, 'supplier-sales', filter],
    enabled: filter !== null,
    placeholderData: keepPreviousData,
    queryFn: async ({ signal }) => {
      const query = filter ?? { from: '', to: '' };
      return unwrap(
        await api.GET('/api/v1/reports/supplier-sales', {
          params: {
            query: {
              from: query.from,
              to: query.to,
              ...(query.supplierId ? { supplierId: query.supplierId } : {}),
              ...(query.repUserId ? { repUserId: query.repUserId } : {}),
            },
          },
          signal,
        }),
      );
    },
  });
}

export type SupplierSalesPdf = Body<'/api/v1/reports/supplier-sales/pdfs'>['data'][number];
export type SupplierSalesPdfRequest = components['schemas']['SupplierSalesPdfRequest'];

const SUPPLIER_SALES_PDFS = [...REPORTS, 'supplier-sales-pdfs'];

/** Who downloaded the page's PDFs, newest first (owner 2026-12-22). */
export function useSupplierSalesPdfs(enabled: boolean) {
  const api = useApiClient();
  return useInfiniteQuery({
    queryKey: SUPPLIER_SALES_PDFS,
    enabled,
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) =>
      unwrap(
        await api.GET('/api/v1/reports/supplier-sales/pdfs', {
          params: { query: { ...(pageParam ? { cursor: pageParam } : {}), limit: 50 } },
          signal,
        }),
      ),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
  });
}

/** Writes a downloaded PDF into the history. */
export function useRecordSupplierSalesPdf() {
  const api = useApiClient();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (body: SupplierSalesPdfRequest): Promise<void> => {
      unwrap(
        await api.POST('/api/v1/reports/supplier-sales/pdfs', {
          params: { header: idempotencyKey(crypto.randomUUID()) },
          body,
        }),
      );
    },
    onSuccess: () => client.invalidateQueries({ queryKey: SUPPLIER_SALES_PDFS }),
  });
}

export type ReceivedReceiptsReport = Body<'/api/v1/reports/received-products/receipts'>;
export type ReceivedReceipt = ReceivedReceiptsReport['receipts'][number];
export type ReceivedProductsReport = Body<'/api/v1/reports/received-products'>;
export type ReceivedPdf = Body<'/api/v1/reports/received-products/pdfs'>['data'][number];
export type ReceivedPdfRequest = components['schemas']['ReceivedPdfRequest'];

export interface ReceivedReceiptsFilter {
  from: string;
  to: string;
  warehouseIds: number[];
}

/** The period's receipts to tick for the «Агуулахад буусан бараа» PDF (owner 2026-12-23). */
export function useReceivedReceipts(filter: ReceivedReceiptsFilter | null) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...REPORTS, 'received-receipts', filter],
    enabled: filter !== null,
    placeholderData: keepPreviousData,
    queryFn: async ({ signal }) => {
      const { from, to, warehouseIds } = filter ?? { from: '', to: '', warehouseIds: [] };
      return unwrap(
        await api.GET('/api/v1/reports/received-products/receipts', {
          params: { query: { from, to, ...(warehouseIds.length ? { warehouseIds } : {}) } },
          signal,
        }),
      );
    },
  });
}

export interface ReceivedProductsFilter extends ReceivedReceiptsFilter {
  /** The ticked receipts, comma separated. */
  receiptIds: string;
}

/** «Агуулахад буусан бараа» (owner 2026-12-21): the ticked receipts' products, for the PDF. */
export function useReceivedProducts(filter: ReceivedProductsFilter | null) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...REPORTS, 'received-products', filter],
    enabled: filter !== null,
    placeholderData: keepPreviousData,
    queryFn: async ({ signal }) => {
      const query = filter ?? { from: '', to: '', warehouseIds: [], receiptIds: '' };
      return unwrap(
        await api.GET('/api/v1/reports/received-products', {
          params: {
            query: {
              from: query.from,
              to: query.to,
              receiptIds: query.receiptIds,
              ...(query.warehouseIds.length ? { warehouseIds: query.warehouseIds } : {}),
            },
          },
          signal,
        }),
      );
    },
  });
}

const RECEIVED_PDFS = [...REPORTS, 'received-products-pdfs'];

/** Who downloaded the page's PDFs, newest first (owner 2026-12-23). */
export function useReceivedPdfs(enabled: boolean) {
  const api = useApiClient();
  return useInfiniteQuery({
    queryKey: RECEIVED_PDFS,
    enabled,
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) =>
      unwrap(
        await api.GET('/api/v1/reports/received-products/pdfs', {
          params: { query: { ...(pageParam ? { cursor: pageParam } : {}), limit: 50 } },
          signal,
        }),
      ),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
  });
}

/** Writes a downloaded PDF into the history. */
export function useRecordReceivedPdf() {
  const api = useApiClient();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (body: ReceivedPdfRequest): Promise<void> => {
      unwrap(
        await api.POST('/api/v1/reports/received-products/pdfs', {
          params: { header: idempotencyKey(crypto.randomUUID()) },
          body,
        }),
      );
    },
    onSuccess: () => client.invalidateQueries({ queryKey: RECEIVED_PDFS }),
  });
}
