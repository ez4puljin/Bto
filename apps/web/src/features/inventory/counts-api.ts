import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { type components, idempotencyKey } from '@tugeel/api-client';
import { MAX_ZERO_LINES } from '@tugeel/shared/inventory';
import { useApiClient } from '@/app/api-client-context';
import { ATTENTION_KEY } from '@/features/home/api';
import { unwrap } from '@/lib/problem';
import { KEYS } from './api';

// Product counts (ADR-0176): the count window, its approval and the variance report.

type Schemas = components['schemas'];
export type StockCountSummary = Schemas['StockCountSummary'];
export type StockCountDetail = Schemas['StockCountDetail'];
export type StockCountSession = Schemas['StockCountSession'];
export type StockCountParticipant = Schemas['StockCountParticipant'];
export type StockCountMarkInput = Schemas['StockCountMarkInput'];
export type StockCountLine = Schemas['StockCountLine'];
export type StockCountEntry = Schemas['StockCountEntry'];
export type StockCountMovedDocument = Schemas['StockCountMovedDocument'];
export type StockCountVarianceRow = Schemas['StockCountVarianceRow'];
export type StockCountSettlement = Schemas['StockCountSettlement'];
export type StockCountSettlementInput = Schemas['StockCountSettlementInput'];
export type StockCountParty = Schemas['StockCountParty'];
export type StockCountPartyKind = StockCountParty['kind'];
export type StockCountCreate = Schemas['StockCountCreateRequest'];
export type StockCountScope = StockCountCreate['scopeMode'];
export type StockCountStatus = StockCountSummary['status'];
export type StockCountUncounted = Schemas['StockCountApproveRequest']['uncounted'];
export type StockCountAccountChoice = Schemas['StockCountAccountChoice'];
export type StockCountSheet = Schemas['StockCountSheet'];
export type StockCountShares = Schemas['StockCountShares'];
export type StockCountShareInput = Schemas['StockCountShareInput'];
export type StockCountSheetRow = Schemas['StockCountSheetRow'];
export type StockCountSheetTotals = Schemas['StockCountSheetTotals'];
export type StockCountRefreshPreview = Schemas['StockCountRefreshPreview'];
export type StockCountRefreshDoc = Schemas['StockCountRefreshDoc'];
export type StockCountHistory = Schemas['StockCountHistory'];
export type StockCountHistoryEvent = Schemas['StockCountHistoryEvent'];
export type StockCountRefreshRecord = Schemas['StockCountRefreshRecord'];

/** The count sheet's views (ADR-0177), the differences first as on the old sheet. */
export const SHEET_FILTERS = [
  'DIFFERENT',
  'MATCHED',
  'UNLISTED',
  'FOREIGN',
  'UNCOUNTED',
  'ALL',
] as const;
export type StockCountSheetFilter = (typeof SHEET_FILTERS)[number];

export interface StockCountSheetQuery {
  filter: StockCountSheetFilter;
  q?: string;
  supplierId?: number;
  categoryId?: number;
  segmentId?: number;
}

const COUNTS = ['inventory', 'counts'] as const;

export interface StockCountFilter {
  warehouseId?: number;
  status?: StockCountStatus;
}

export function useStockCounts(filter: StockCountFilter) {
  const api = useApiClient();
  return useInfiniteQuery({
    queryKey: [...COUNTS, 'list', filter],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) =>
      unwrap(
        await api.GET('/api/v1/stock-counts', {
          params: { query: { ...filter, cursor: pageParam, limit: 50 } },
          signal,
        }),
      ),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
  });
}

/** The count window; refreshed while people are counting, so sent numbers show up by themselves. */
export function useStockCount(id: number) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...COUNTS, id, 'detail'],
    enabled: Number.isInteger(id),
    refetchOnWindowFocus: true,
    queryFn: async ({ signal }) =>
      unwrap(await api.GET('/api/v1/stock-counts/{id}', { params: { path: { id } }, signal })),
    refetchInterval: (query) => (query.state.data?.status === 'COUNTING' ? 15_000 : false),
  });
}

/** Who was called to the count and their marks (ADR-0393). */
export function useStockCountParticipants(id: number) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...COUNTS, id, 'participants'],
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/stock-counts/{id}/participants', {
          params: { path: { id } },
          signal,
        }),
      ),
  });
}

/** Every product of the count the filters keep, with the tiles over the whole count (ADR-0177). */
export function useStockCountSheet(id: number, query: StockCountSheetQuery, live: boolean) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...COUNTS, id, 'sheet', query],
    enabled: Number.isInteger(id),
    refetchInterval: live ? 15_000 : false,
    placeholderData: keepPreviousData,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/stock-counts/{id}/sheet', {
          params: { path: { id }, query: { ...query, q: query.q || undefined } },
          signal,
        }),
      ),
  });
}

export function useStockCountLineEntries(id: number, lineId: number | undefined) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...COUNTS, id, 'entries', lineId],
    enabled: lineId !== undefined,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/stock-counts/{id}/lines/{lineId}/entries', {
          params: { path: { id, lineId: lineId ?? 0 } },
          signal,
        }),
      ),
  });
}

export function useStockCountLineMoved(id: number, lineId: number | undefined) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...COUNTS, id, 'moved', lineId],
    enabled: lineId !== undefined,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/stock-counts/{id}/lines/{lineId}/moved', {
          params: { path: { id, lineId: lineId ?? 0 } },
          signal,
        }),
      ),
  });
}

/** ADR-0372: the documents «Үлдэгдэл шинэчлэх» may take, read fresh each time it opens. */
export function useStockCountRefreshPreview(id: number, enabled: boolean) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...COUNTS, id, 'refresh'],
    enabled,
    gcTime: 0,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/stock-counts/{id}/refresh', { params: { path: { id } }, signal }),
      ),
  });
}

/** ADR-0372: everything recorded on the count, each refresh in full. */
export function useStockCountHistory(id: number, enabled: boolean) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...COUNTS, id, 'history'],
    enabled,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/stock-counts/{id}/history', { params: { path: { id } }, signal }),
      ),
  });
}

/** The accounts a count's difference may go to (kept in the finance settings). */
export function useStockCountAccountChoices(enabled: boolean) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...COUNTS, 'accounts'],
    enabled,
    staleTime: 60_000,
    queryFn: async ({ signal }) =>
      unwrap(await api.GET('/api/v1/stock-counts/accounts', { signal })),
  });
}

/** ADR-0369: what employees bearing the difference would split, at today's selling price. */
export function useStockCountSharePreview(
  id: number,
  uncounted: StockCountUncounted,
  enabled: boolean,
) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...COUNTS, id, 'share-preview', uncounted],
    enabled,
    placeholderData: keepPreviousData,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/stock-counts/{id}/share-preview', {
          params: { path: { id }, query: { uncounted } },
          signal,
        }),
      ),
  });
}

export interface StockCountVarianceFilter {
  from: string;
  to: string;
  warehouseId?: number;
  q?: string;
}

export function useStockCountVariance(filter: StockCountVarianceFilter) {
  const api = useApiClient();
  return useInfiniteQuery({
    queryKey: [...COUNTS, 'variance', filter],
    enabled: filter.from !== '' && filter.to !== '',
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) =>
      unwrap(
        await api.GET('/api/v1/stock-counts/variance', {
          params: {
            query: { ...filter, q: filter.q || undefined, cursor: pageParam, limit: 100 },
          },
          signal,
        }),
      ),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
  });
}

export function useStockCountMutations() {
  const api = useApiClient();
  const queryClient = useQueryClient();
  const invalidate = (...keys: (readonly unknown[])[]) =>
    Promise.all(
      [...keys, ATTENTION_KEY].map((queryKey) => queryClient.invalidateQueries({ queryKey })),
    );
  const changed = () => invalidate(COUNTS);

  return {
    create: useMutation({
      mutationFn: async ({ key, ...body }: StockCountCreate & { key: string }) =>
        unwrap(
          await api.POST('/api/v1/stock-counts', {
            params: { header: idempotencyKey(key) },
            body,
          }),
        ),
      onSuccess: changed,
    }),
    close: useMutation({
      mutationFn: async (id: number) =>
        unwrap(await api.POST('/api/v1/stock-counts/{id}/close', { params: { path: { id } } })),
      onSuccess: changed,
    }),
    reopen: useMutation({
      mutationFn: async (id: number) =>
        unwrap(await api.POST('/api/v1/stock-counts/{id}/reopen', { params: { path: { id } } })),
      onSuccess: changed,
    }),
    cancel: useMutation({
      mutationFn: async (id: number) =>
        unwrap(await api.POST('/api/v1/stock-counts/{id}/cancel', { params: { path: { id } } })),
      onSuccess: changed,
    }),
    setBalanceDate: useMutation({
      mutationFn: async ({ id, balanceDate }: { id: number; balanceDate: string }) =>
        unwrap(
          await api.PUT('/api/v1/stock-counts/{id}/balance-date', {
            params: { path: { id } },
            body: { balanceDate },
          }),
        ),
      onSuccess: changed,
    }),
    refresh: useMutation({
      mutationFn: async ({
        id,
        key,
        docs,
      }: {
        id: number;
        key: string;
        docs: { docType: string; docId: number; throughLedgerId: number }[];
      }) =>
        unwrap(
          await api.POST('/api/v1/stock-counts/{id}/refresh', {
            params: { path: { id }, header: idempotencyKey(key) },
            body: { docs },
          }),
        ),
      // After approval a refresh moves the warehouse's stock too.
      onSuccess: () => invalidate(COUNTS, KEYS.stock),
    }),
    approve: useMutation({
      mutationFn: async ({
        id,
        uncounted,
        payrollMonth = null,
        shares = null,
      }: {
        id: number;
        uncounted: StockCountUncounted;
        /** ADR-0359 #7: the month whose pay takes employees' charged shortage; null keeps receivables. */
        payrollMonth?: string | null;
        /** ADR-0369: employees bearing the difference by percent; needs payrollMonth. */
        shares?: StockCountShareInput[] | null;
      }) =>
        unwrap(
          await api.POST('/api/v1/stock-counts/{id}/approve', {
            params: { path: { id } },
            body: { uncounted, payrollMonth, shares },
          }),
        ),
      // The warehouse's stock becomes the counted quantity.
      onSuccess: () => invalidate(COUNTS, KEYS.stock),
    }),
    defaults: useMutation({
      mutationFn: async ({
        id,
        ...body
      }: {
        id: number;
        surplus?: StockCountSettlementInput | null;
        shortage?: StockCountSettlementInput | null;
      }) =>
        unwrap(
          await api.PUT('/api/v1/stock-counts/{id}/defaults', { params: { path: { id } }, body }),
        ),
      onSuccess: changed,
    }),
    lineSettlement: useMutation({
      mutationFn: async ({
        id,
        lineId,
        settlement,
      }: {
        id: number;
        lineId: number;
        settlement: StockCountSettlementInput | null;
      }) =>
        unwrap(
          await api.PUT('/api/v1/stock-counts/{id}/lines/{lineId}/settlement', {
            params: { path: { id, lineId } },
            body: { settlement },
          }),
        ),
      onSuccess: changed,
    }),
    /** Why a product differs; an empty text clears it. */
    reason: useMutation({
      mutationFn: async ({ id, lineId, reason }: { id: number; lineId: number; reason: string }) =>
        unwrap(
          await api.PUT('/api/v1/stock-counts/{id}/lines/{lineId}/reason', {
            params: { path: { id, lineId } },
            body: { reason: reason.trim() === '' ? null : reason.trim() },
          }),
        ),
      onSuccess: (_data, input) =>
        queryClient.invalidateQueries({ queryKey: [...COUNTS, input.id, 'sheet'] }),
    }),
    /** The counted quantity typed in the window, in base units (ADR-0181). */
    counted: useMutation({
      mutationFn: async ({ id, lineId, qty }: { id: number; lineId: number; qty: string }) =>
        unwrap(
          await api.PUT('/api/v1/stock-counts/{id}/lines/{lineId}/counted', {
            params: { path: { id, lineId } },
            body: { qty },
          }),
        ),
      onSuccess: changed,
    }),
    /** «0 болгох»: the ticked uncounted products counted as none. */
    zero: useMutation({
      mutationFn: async ({ id, lineIds }: { id: number; lineIds: number[] }) => {
        let done = 0;
        for (let at = 0; at < lineIds.length; at += MAX_ZERO_LINES) {
          const result = unwrap(
            await api.PUT('/api/v1/stock-counts/{id}/zero-uncounted', {
              params: { path: { id } },
              body: { lineIds: lineIds.slice(at, at + MAX_ZERO_LINES) },
            }),
          );
          done += result.changed;
        }
        return done;
      },
      onSettled: changed,
    }),
    participants: useMutation({
      mutationFn: async ({ id, userIds }: { id: number; userIds: number[] }) =>
        unwrap(
          await api.PUT('/api/v1/stock-counts/{id}/participants', {
            params: { path: { id } },
            body: { userIds },
          }),
        ),
      onSuccess: changed,
    }),
    marks: useMutation({
      mutationFn: async ({ id, marks }: { id: number; marks: StockCountMarkInput[] }) =>
        unwrap(
          await api.PUT('/api/v1/stock-counts/{id}/participants/marks', {
            params: { path: { id } },
            body: { marks },
          }),
        ),
      onSuccess: changed,
    }),
    sendFor: useMutation({
      mutationFn: async ({ id, sessionId }: { id: number; sessionId: number }) =>
        unwrap(
          await api.POST('/api/v1/stock-counts/{id}/sessions/{sessionId}/send', {
            params: { path: { id, sessionId } },
          }),
        ),
      onSuccess: changed,
    }),
  };
}
