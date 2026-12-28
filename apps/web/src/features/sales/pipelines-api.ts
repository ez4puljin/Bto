import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { type components, idempotencyKey } from '@tugeel/api-client';
import type { CardSort, OrderChannel, PrintKind } from '@tugeel/shared/sales';
import { useMemo, useRef } from 'react';
import { useApiClient } from '@/app/api-client-context';
import { ATTENTION_KEY } from '@/features/home/api';
import type { ApiClient } from '@/lib/api';
import { unwrap } from '@/lib/problem';
import { type PrintFormat, printFormatParam } from '@/lib/print-format';
import { randomUuid } from '@/lib/uuid';
import { type CardMove, withCardsMoved } from './stage-cards';

type Schemas = components['schemas'];
export type SalesBoard = Schemas['SalesBoard'];
export type PipelineSummary = Schemas['SalesPipelineSummary'];
export type SalesPipeline = Schemas['SalesPipeline'];
export type SalesStage = Schemas['SalesStage'];
export type PipelineRequest = Schemas['SalesPipelineRequest'];
export type StageInput = Schemas['SalesStageInput'];
export type StageCards = Schemas['SalesStageCards'];
export type PipelineAuthor = Schemas['SalesPipelineAuthor'];
export type OrderCard = Schemas['SalesOrderCard'];
export type PickLineInfo = Schemas['SalesOrderPickLineInfo'];
export type MoveResult = Schemas['SalesOrderMoveResult'];
export type EbarimtBuyerFound = Schemas['SalesEbarimtBuyer'];
export type ChannelDefault = Schemas['SalesChannelDefault'];
export type Numbering = Schemas['SalesNumbering'];
export type PickPart = Schemas['SalesOrderPickPart'];

/** The cards and list filters as the API takes them (`orderFilterQuery`). */
export interface FilterQuery {
  q?: string;
  customerId?: number;
  warehouseId?: number;
  mine?: boolean;
  createdById?: number;
  channel?: OrderChannel;
  fulfilment?: 'PICKUP' | 'DELIVERY';
  paymentMethod?: 'CASH' | 'BANK_TRANSFER' | 'CREDIT';
  deliveryFrom?: string;
  deliveryTo?: string;
}

export interface ListQuery extends FilterQuery {
  pipeline?: string;
  stageId?: number;
  status?: Schemas['SalesOrderDetail']['status'];
  archived?: 'exclude' | 'include' | 'only';
}

export const SALES_KEYS = {
  all: ['sales'] as const,
  boards: ['sales', 'boards'] as const,
  /** «Бэлтгэлийн хяналт» (ADR-0388); under `all`, so a move or a pick reads it again. */
  overview: ['sales', 'overview'] as const,
  counts: ['sales', 'counts'] as const,
  pipelines: ['sales', 'pipelines'] as const,
  pipeline: (id: number) => ['sales', 'pipelines', id] as const,
  cards: (id: number, filters: FilterQuery) =>
    ['sales', 'pipelines', id, 'cards', filters] as const,
  channels: ['sales', 'settings', 'channels'] as const,
  numbering: ['sales', 'settings', 'numbering'] as const,
  orders: ['sales', 'orders'] as const,
  pickInfo: (orderId: number) => ['sales', 'orders', orderId, 'pick-info'] as const,
  pickers: (warehouseId: number) => ['sales', 'picks', 'pickers', warehouseId] as const,
};

/** The boards with the pipelines the caller sees (managers: also empty and, asked, archived). */
export function useBoardTree(archived = false) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...SALES_KEYS.boards, archived],
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/sales-boards', {
          params: { query: archived ? { archived: true } : {} },
          signal,
        }),
      ),
  });
}

const pipelineQuery = (api: ApiClient, id: number) => ({
  queryKey: SALES_KEYS.pipeline(id),
  queryFn: async ({ signal }: { signal: AbortSignal }) =>
    unwrap(await api.GET('/api/v1/sales-pipelines/{id}', { params: { path: { id } }, signal })),
});

const cardsQuery = (api: ApiClient, id: number, filters: FilterQuery) => ({
  queryKey: SALES_KEYS.cards(id, filters),
  queryFn: async ({ signal }: { signal: AbortSignal }) =>
    unwrap(
      await api.GET('/api/v1/sales-pipelines/{id}/cards', {
        params: { path: { id }, query: filters },
        signal,
      }),
    ),
});

export function usePipeline(id: number | null) {
  const api = useApiClient();
  return useQuery({ ...pipelineQuery(api, id ?? 0), enabled: id !== null });
}

/**
 * How many orders of each pipeline are not finished (ADR-0404), read again every 30 s: the board
 * where something came in shows it without being opened.
 */
export function usePipelineCounts(): ReadonlyMap<number, number> {
  const api = useApiClient();
  const { data } = useQuery({
    queryKey: SALES_KEYS.counts,
    refetchInterval: 30_000,
    refetchOnWindowFocus: true,
    queryFn: async ({ signal }) => unwrap(await api.GET('/api/v1/sales-boards/counts', { signal })),
  });
  return useMemo(
    () => new Map((data ?? []).map((entry) => [entry.pipelineId, entry.open] as const)),
    [data],
  );
}

/** Reads a pipeline and its cards ahead, as the pointer reaches its name: the press shows them. */
export function usePrefetchPipeline() {
  const api = useApiClient();
  const queryClient = useQueryClient();
  return (id: number, filters: FilterQuery) => {
    const staleTime = 10_000;
    void queryClient.prefetchQuery({ ...pipelineQuery(api, id), staleTime });
    void queryClient.prefetchQuery({ ...cardsQuery(api, id, filters), staleTime });
  };
}

/**
 * The transfer boards among the given pipelines, whose papers name no payment (`takesPayment`), and
 * their stages that make the movement (action TRANSFER): the door lock's barcode prints only there
 * (ADR-0381, owner 2026-12-22). A pipeline the caller can't read counts as none.
 */
export function useTransferBoards(pipelineIds: readonly (number | null)[]) {
  const api = useApiClient();
  const ids = [...new Set(pipelineIds.filter((id): id is number => id !== null))];
  return useQueries({
    queries: ids.map((id) => pipelineQuery(api, id)),
    combine: (results) => {
      const transfers = results.flatMap(({ data }) => (data?.kind === 'TRANSFER' ? [data] : []));
      return {
        isPending: results.some((result) => result.isPending && !result.isError),
        pipelineIds: new Set(transfers.map((pipeline) => pipeline.id)),
        movementStageIds: new Set(
          transfers.flatMap((pipeline) =>
            pipeline.stages.filter((stage) => stage.action === 'TRANSFER').map((stage) => stage.id),
          ),
        ),
      };
    },
  });
}

/** A pipeline's cards; read again every 30 s and on focus (others move cards too). */
export function useStageCards(id: number | null, filters: FilterQuery) {
  const api = useApiClient();
  return useQuery({
    ...cardsQuery(api, id ?? 0, filters),
    enabled: id !== null,
    refetchInterval: 30_000,
    refetchOnWindowFocus: true,
    // While a filter changes the cards stand; another pipeline's would empty every column.
    placeholderData: (previous, query) => (query?.queryKey[2] === id ? previous : undefined),
  });
}

/**
 * Who entered a pipeline's orders, each with how many of theirs stand on its board; read again
 * with the cards. Null: nobody is asked for.
 */
export function usePipelineAuthors(id: number | null) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...SALES_KEYS.pipeline(id ?? 0), 'authors'],
    enabled: id !== null,
    refetchInterval: 30_000,
    refetchOnWindowFocus: true,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/sales-pipelines/{id}/authors', {
          params: { path: { id: id ?? 0 } },
          signal,
        }),
      ),
  });
}

/** The order list of the work page (keyset, 50 a page, the total on the first). */
export function useOrderList(query: ListQuery, enabled = true) {
  const api = useApiClient();
  return useInfiniteQuery({
    queryKey: [...SALES_KEYS.orders, 'list', query],
    enabled,
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) =>
      unwrap(
        await api.GET('/api/v1/sales-orders', {
          params: { query: { ...query, cursor: pageParam, limit: 50 } },
          signal,
        }),
      ),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
  });
}

/** An order's id from its number (the list's search, the exact number kept); null when unseen. */
export function useOrderIdByNumber(number: string | null) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...SALES_KEYS.orders, 'by-number', number],
    enabled: number !== null,
    queryFn: async ({ signal }) => {
      const page = unwrap(
        await api.GET('/api/v1/sales-orders', {
          params: { query: { q: number ?? '', archived: 'include', limit: 20 } },
          signal,
        }),
      );
      return page.data.find((row) => row.number === number)?.id ?? null;
    },
  });
}

/** The listed orders' lines as an Excel file (the list's filters). */
export function useOrdersExport() {
  const api = useApiClient();
  return useMutation({
    mutationFn: async (query: ListQuery): Promise<Blob> =>
      unwrap(
        await api.GET('/api/v1/sales-orders/export.xlsx', {
          params: { query },
          parseAs: 'blob',
        }),
      ),
  });
}

/**
 * Up to 100 orders for one printout: read when it is asked for, never kept for the next. A sales
 * document has every warehouse's goods, any other paper those the user sees (ADR-0415).
 */
export function useOrderBatch(ids: readonly number[], kind: PrintKind = 'PICK_LIST') {
  const api = useApiClient();
  return useQuery({
    queryKey: [...SALES_KEYS.orders, 'batch', kind, ids],
    enabled: ids.length > 0,
    gcTime: 0,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/sales-orders/batch', {
          params: { query: { ids: ids.join(','), kind } },
          signal,
        }),
      ),
  });
}

export function useChannels() {
  const api = useApiClient();
  return useQuery({
    queryKey: SALES_KEYS.channels,
    queryFn: async ({ signal }) =>
      unwrap(await api.GET('/api/v1/sales-settings/channels', { signal })),
  });
}

export function useNumbering() {
  const api = useApiClient();
  return useQuery({
    queryKey: SALES_KEYS.numbering,
    queryFn: async ({ signal }) =>
      unwrap(await api.GET('/api/v1/sales-settings/numbering', { signal })),
  });
}

export function usePickInfo(orderId: number | null) {
  const api = useApiClient();
  return useQuery({
    queryKey: SALES_KEYS.pickInfo(orderId ?? 0),
    enabled: orderId !== null,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/sales-orders/{id}/pick-info', {
          params: { path: { id: orderId ?? 0 } },
          signal,
        }),
      ),
  });
}

/** Who may pick in a warehouse, for the lead's «Хуваарилах». */
export function usePickers(warehouseId: number | null) {
  const api = useApiClient();
  return useQuery({
    queryKey: SALES_KEYS.pickers(warehouseId ?? 0),
    enabled: warehouseId !== null,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/sales-picks/pickers', {
          params: { query: { warehouseId: warehouseId ?? 0 } },
          signal,
        }),
      ),
  });
}

export function useSalesMutations() {
  const api = useApiClient();
  const queryClient = useQueryClient();
  const changed = () => queryClient.invalidateQueries({ queryKey: SALES_KEYS.all });
  const done = { onSuccess: () => changed() };
  return {
    createBoard: useMutation({
      mutationFn: async (body: { name: string; branchId: number | null }) =>
        unwrap(await api.POST('/api/v1/sales-boards', { body })),
      ...done,
    }),
    updateBoard: useMutation({
      mutationFn: async ({ id, ...body }: { id: number; name: string; branchId: number | null }) =>
        unwrap(await api.PUT('/api/v1/sales-boards/{id}', { params: { path: { id } }, body })),
      ...done,
    }),
    archiveBoard: useMutation({
      mutationFn: async (id: number) =>
        unwrap(await api.DELETE('/api/v1/sales-boards/{id}', { params: { path: { id } } })),
      ...done,
    }),
    unarchiveBoard: useMutation({
      mutationFn: async (id: number) =>
        unwrap(await api.POST('/api/v1/sales-boards/{id}/unarchive', { params: { path: { id } } })),
      ...done,
    }),
    createPipeline: useMutation({
      mutationFn: async (body: PipelineRequest) =>
        unwrap(await api.POST('/api/v1/sales-pipelines', { body })),
      ...done,
    }),
    savePipeline: useMutation({
      mutationFn: async ({ id, body }: { id: number; body: PipelineRequest }) =>
        unwrap(await api.PUT('/api/v1/sales-pipelines/{id}', { params: { path: { id } }, body })),
      ...done,
    }),
    copyPipeline: useMutation({
      mutationFn: async ({ id, ...body }: { id: number; name: string; boardId: number }) =>
        unwrap(
          await api.POST('/api/v1/sales-pipelines/{id}/copy', { params: { path: { id } }, body }),
        ),
      ...done,
    }),
    archivePipeline: useMutation({
      mutationFn: async (id: number) =>
        unwrap(
          await api.POST('/api/v1/sales-pipelines/{id}/archive', { params: { path: { id } } }),
        ),
      ...done,
    }),
    unarchivePipeline: useMutation({
      mutationFn: async (id: number) =>
        unwrap(
          await api.POST('/api/v1/sales-pipelines/{id}/unarchive', { params: { path: { id } } }),
        ),
      ...done,
    }),
    archiveStage: useMutation({
      mutationFn: async (id: number) =>
        unwrap(await api.DELETE('/api/v1/sales-stages/{id}', { params: { path: { id } } })),
      ...done,
    }),
    sortStage: useMutation({
      mutationFn: async ({ id, sort }: { id: number; sort: CardSort }) =>
        unwrap(
          await api.PUT('/api/v1/sales-stages/{id}/sort', {
            params: { path: { id } },
            body: { sort },
          }),
        ),
      ...done,
    }),
    archiveCards: useMutation({
      mutationFn: async (id: number) =>
        unwrap(
          await api.POST('/api/v1/sales-stages/{id}/archive-cards', { params: { path: { id } } }),
        ),
      ...done,
    }),
    setChannel: useMutation({
      mutationFn: async (body: {
        channel: ChannelDefault['channel'];
        pipelineId: number | null;
        stageId: number | null;
      }) => unwrap(await api.PUT('/api/v1/sales-settings/channels', { body })),
      // The home page warns while the customer app's orders have no stage (ADR-0079 #5).
      onSuccess: () =>
        Promise.all([changed(), queryClient.invalidateQueries({ queryKey: ATTENTION_KEY })]),
    }),
    setNumbering: useMutation({
      mutationFn: async (body: { pattern: string; digits: number }) =>
        unwrap(await api.PUT('/api/v1/sales-settings/numbering', { body })),
      ...done,
    }),
    pick: useMutation({
      mutationFn: async ({
        orderId,
        key,
        lines,
      }: {
        orderId: number;
        key: string;
        lines: { lineId: number; qty: string; binId: number }[];
      }) =>
        unwrap(
          await api.POST('/api/v1/sales-orders/{id}/pick', {
            params: { path: { id: orderId }, header: idempotencyKey(key) },
            body: { lines },
          }),
        ),
      ...done,
    }),
    takePart: useMutation({
      mutationFn: async ({ orderId, warehouseId }: { orderId: number; warehouseId: number }) =>
        unwrap(
          await api.POST('/api/v1/sales-orders/{id}/picks/{warehouseId}/take', {
            params: { path: { id: orderId, warehouseId } },
          }),
        ),
      ...done,
    }),
    pickPart: useMutation({
      mutationFn: async ({
        orderId,
        warehouseId,
        key,
        lines,
      }: {
        orderId: number;
        warehouseId: number;
        key: string;
        lines: { lineId: number; qty: string; binId: number }[];
      }) =>
        unwrap(
          await api.POST('/api/v1/sales-orders/{id}/picks/{warehouseId}/pick', {
            params: { path: { id: orderId, warehouseId }, header: idempotencyKey(key) },
            body: { lines },
          }),
        ),
      ...done,
    }),
    assignPart: useMutation({
      mutationFn: async ({
        orderId,
        warehouseId,
        userId,
      }: {
        orderId: number;
        warehouseId: number;
        userId: number;
      }) =>
        unwrap(
          await api.POST('/api/v1/sales-orders/{id}/picks/{warehouseId}/assign', {
            params: { path: { id: orderId, warehouseId } },
            body: { userId },
          }),
        ),
      ...done,
    }),
    reopenPart: useMutation({
      mutationFn: async ({ orderId, warehouseId }: { orderId: number; warehouseId: number }) =>
        unwrap(
          await api.POST('/api/v1/sales-orders/{id}/picks/{warehouseId}/reopen', {
            params: { path: { id: orderId, warehouseId } },
          }),
        ),
      ...done,
    }),
    archiveOrder: useMutation({
      mutationFn: async (id: number) =>
        unwrap(await api.POST('/api/v1/sales-orders/{id}/archive', { params: { path: { id } } })),
      ...done,
    }),
    unarchiveOrder: useMutation({
      mutationFn: async (id: number) =>
        unwrap(await api.POST('/api/v1/sales-orders/{id}/unarchive', { params: { path: { id } } })),
      ...done,
    }),
  };
}

/** One card's move, as the server takes it (ADR-0056 #3). */
export interface MoveInput {
  orderId: number;
  stageId: number;
  /** ADR-0399: where this screen shows the card. */
  fromStageId?: number;
  reason?: string;
  /** ADR-0302: the organisation's register number for its VAT receipt. */
  ebarimtBuyerNo?: string;
}

/**
 * Moving cards (ADR-0404): the request; the cards put into their new column the moment it is
 * answered, so nobody waits for the board to be read again; and reading it again, once after the
 * last of several moves.
 */
export function useCardMoves() {
  const api = useApiClient();
  const queryClient = useQueryClient();
  // A step keeps its key until it went through: pressed again after a lost answer, it is the same
  // request, and several cards on their way never share one.
  const keys = useRef(new Map<string, string>());
  return {
    async send({ orderId, stageId, fromStageId, reason, ebarimtBuyerNo }: MoveInput) {
      const step = `${orderId}:${fromStageId ?? ''}:${stageId}`;
      const key = keys.current.get(step) ?? randomUuid();
      keys.current.set(step, key);
      const result = unwrap(
        await api.POST('/api/v1/sales-orders/{id}/move', {
          params: { path: { id: orderId }, header: idempotencyKey(key) },
          body: {
            stageId,
            ...(fromStageId ? { fromStageId } : {}),
            ...(reason ? { reason } : {}),
            ...(ebarimtBuyerNo ? { ebarimtBuyerNo } : {}),
          },
        }),
      );
      keys.current.delete(step);
      // Open in its panel: it stands on the new stage at once, and its button names the next one.
      queryClient.setQueryData<MoveResult['order']>(
        [...SALES_KEYS.orders, orderId],
        (open) => open && result.order,
      );
      return result;
    },
    place(move: Omit<CardMove, 'sort'> & { pipelineId: number | null }) {
      const pipeline =
        move.pipelineId === null
          ? undefined
          : queryClient.getQueryData<SalesPipeline>(SALES_KEYS.pipeline(move.pipelineId));
      const sort =
        pipeline?.stages.find((stage) => stage.id === move.stageId)?.cardSort ?? 'NEWEST';
      queryClient.setQueriesData<StageCards[]>(
        {
          queryKey: SALES_KEYS.pipelines,
          predicate: ({ queryKey }) => queryKey[3] === 'cards',
        },
        (columns) => columns && withCardsMoved(columns, { ...move, sort }),
      );
    },
    refresh: () => queryClient.invalidateQueries({ queryKey: SALES_KEYS.all }),
  };
}

/**
 * Tells the server that these orders' pick lists went to the printer: their cards move into the
 * pipeline's print stage by themselves (ADR-0399). The paper never waits for it nor shows its
 * failure: a card left behind is moved by hand.
 */
export function useReportPickListsPrinted() {
  const api = useApiClient();
  return async (orderIds: readonly number[]): Promise<void> => {
    if (orderIds.length === 0) return;
    await api
      .POST('/api/v1/sales-orders/pick-lists-printed', { body: { orderIds: [...orderIds] } })
      .catch(() => undefined);
  };
}

/** Opens a printable page in a new tab (ADR-0056 #7); it prints itself. */
export function openPrint(path: string): void {
  window.open(path, '_blank', 'noopener');
}

/** The printable page of one order (ADR-0056 #7) on this computer's paper (ADR-0058). */
export function orderPrintPath(orderId: number, kind: PrintKind, format: PrintFormat): string {
  return `/sales/orders/${orderId}/print/${kind}?format=${printFormatParam(format)}`;
}

/** The order's sales document again from the prepared quantities (ADR-0313). */
export function orderReprintPath(orderId: number, format: PrintFormat): string {
  return `${orderPrintPath(orderId, 'DELIVERY_NOTE', format)}&reprint=1`;
}

/** The printable page of several orders, one per sheet (ADR-0057 #7, ADR-0058). */
export function batchPrintPath(
  kind: PrintKind,
  ids: readonly number[],
  format: PrintFormat,
): string {
  return `/sales/print/${kind}?ids=${ids.join(',')}&format=${printFormatParam(format)}`;
}

/** Where an order sits: «board / pipeline», or the pipeline alone when its board reads the same. */
export function placeName(boardName: string | null | undefined, pipelineName: string): string {
  return boardName && boardName !== pipelineName ? `${boardName} / ${pipelineName}` : pipelineName;
}
