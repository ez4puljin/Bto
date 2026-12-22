import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { type components, idempotencyKey } from '@tugeel/api-client';
import { useApiClient } from '@/app/api-client-context';
import { ATTENTION_KEY } from '@/features/home/api';
import { unwrap } from '@/lib/problem';

type Schemas = components['schemas'];
export type PosSettings = Schemas['PosSettings'];
export type PosSettingsPatch = Schemas['PosSettingsPatch'];
export type EdgeNode = Schemas['PosEdgeNode'];
export type EdgeNodeRequest = Schemas['PosEdgeNodeRequest'];
export type EdgeNodePatch = Schemas['PosEdgeNodePatch'];
export type Till = Schemas['PosTill'];
export type TillRequest = Schemas['PosTillRequest'];
export type TillPatch = Schemas['PosTillPatch'];
export type Cashier = Schemas['PosCashier'];
export type Shift = Schemas['PosShift'];
export type ShiftStatus = Shift['status'];
export type Sale = Schemas['PosSale'];
export type SaleDetail = Schemas['PosSaleDetail'];
export type SalesSummary = Schemas['PosSalesSummary'];
export type SaleKind = Sale['kind'];
export type EbarimtStatus = Sale['ebarimtStatus'];
export type Shortfall = Schemas['PosShortfall'];
export type Rejection = Schemas['PosSyncRejection'];
export type PosAttention = Schemas['PosAttention'];
export type HandoverRequest = Schemas['PosHandoverRequest'];
export type DevSaleRequest = Schemas['PosDevSaleRequest'];
export type DevOpenShiftRequest = Schemas['PosDevOpenShiftRequest'];
export type DevCloseShiftRequest = Schemas['PosDevCloseShiftRequest'];
export type QuickGroup = Schemas['PosQuickGroup'];
export type QuickButton = Schemas['PosQuickButton'];
export type QuickButtonsRequest = Schemas['PosQuickButtonsRequest'];
export type Void = Schemas['PosVoid'];
export type VoidDetail = Schemas['PosVoidDetail'];
export type VoidReason = Void['reason'];
export type PaymentType = Schemas['PosPaymentType'];
export type PaymentTypesRequest = Schemas['PosPaymentTypesRequest'];
export type DayCount = Schemas['PosDayCount'];
export type ApprovalCode = Schemas['PosApprovalCode'];

/** Idempotent routes take the key from the caller: one key per user intent (ADR-0004). */
type Keyed<T> = T & { key: string };

export const POS_KEYS = {
  settings: ['pos', 'settings'] as const,
  nodes: ['pos', 'nodes'] as const,
  tills: ['pos', 'tills'] as const,
  cashiers: ['pos', 'cashiers'] as const,
  shifts: ['pos', 'shifts'] as const,
  sales: ['pos', 'sales'] as const,
  shortfalls: ['pos', 'shortfalls'] as const,
  rejections: ['pos', 'rejections'] as const,
  quickButtons: ['pos', 'quick-buttons'] as const,
  voids: ['pos', 'voids'] as const,
  paymentTypes: ['pos', 'payment-types'] as const,
  dayCounts: ['pos', 'day-counts'] as const,
};

export function usePosSettings(options: { enabled?: boolean } = {}) {
  const api = useApiClient();
  return useQuery({
    queryKey: POS_KEYS.settings,
    enabled: options.enabled ?? true,
    queryFn: async ({ signal }) => unwrap(await api.GET('/api/v1/pos/settings', { signal })),
  });
}

export function useEdgeNodes(enabled = true) {
  const api = useApiClient();
  return useQuery({
    queryKey: POS_KEYS.nodes,
    enabled,
    queryFn: async ({ signal }) => unwrap(await api.GET('/api/v1/pos/edge-nodes', { signal })),
  });
}

/** ADR-0289: one till with its own settings, for its «Посын тохиргоо» page. */
export function useTill(id: number) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...POS_KEYS.tills, 'detail', id],
    enabled: Number.isInteger(id) && id > 0,
    queryFn: async ({ signal }) =>
      unwrap(await api.GET('/api/v1/pos/tills/{id}', { params: { path: { id } }, signal })),
  });
}

export function useTills(edgeNodeId?: number, enabled = true) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...POS_KEYS.tills, edgeNodeId ?? 'all'],
    enabled,
    queryFn: async ({ signal }) =>
      unwrap(await api.GET('/api/v1/pos/tills', { params: { query: { edgeNodeId } }, signal })),
  });
}

/**
 * ADR-0270: «Засварын код» — the person's one-minute code, read again every two seconds so the
 * next one shows as soon as a till has used it.
 */
export function useApprovalCode() {
  const api = useApiClient();
  return useQuery({
    queryKey: ['pos', 'approval-code'] as const,
    refetchInterval: 2000,
    refetchIntervalInBackground: false,
    queryFn: async ({ signal }) =>
      unwrap(await api.GET('/api/v1/pos/approval-codes/current', { signal })),
  });
}

export function useCashiers(enabled = true) {
  const api = useApiClient();
  return useQuery({
    queryKey: POS_KEYS.cashiers,
    enabled,
    queryFn: async ({ signal }) => unwrap(await api.GET('/api/v1/pos/cashiers', { signal })),
  });
}

export interface ShiftFilter {
  edgeNodeId?: number;
  tillId?: number;
  cashierUserId?: number;
  status?: ShiftStatus;
  from?: string;
  to?: string;
}

export function useShifts(filter: ShiftFilter, options: { enabled?: boolean } = {}) {
  const api = useApiClient();
  return useInfiniteQuery({
    queryKey: [...POS_KEYS.shifts, 'list', filter],
    enabled: options.enabled ?? true,
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) =>
      unwrap(
        await api.GET('/api/v1/pos/shifts', {
          params: { query: { ...filter, cursor: pageParam, limit: 50 } },
          signal,
        }),
      ),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
  });
}

/** The documents the centre refused and nobody has replayed yet (ADR-0063 #4). */
export function useOpenRejections(enabled: boolean) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...POS_KEYS.rejections, 'open'],
    enabled,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/pos/sync-rejections', {
          params: { query: { replayed: false, limit: 50 } },
          signal,
        }),
      ).data,
  });
}

export function useShift(id: number | null) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...POS_KEYS.shifts, 'detail', id],
    enabled: id !== null,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/pos/shifts/{id}', { params: { path: { id: id ?? 0 } }, signal }),
      ),
  });
}

export interface SaleFilter {
  q?: string;
  edgeNodeId?: number;
  tillId?: number;
  shiftId?: number;
  cashierUserId?: number;
  kind?: SaleKind;
  ebarimtStatus?: EbarimtStatus;
  /** Owner 2026-12-14: only documents paid (in part) this way. */
  tender?: SaleTender;
  from?: string;
  to?: string;
}

export const SALE_TENDERS = ['CASH', 'CARD', 'TRANSFER', 'CREDIT'] as const;
export type SaleTender = (typeof SALE_TENDERS)[number];

export function useSales(filter: SaleFilter, options: { enabled?: boolean } = {}) {
  const api = useApiClient();
  return useInfiniteQuery({
    queryKey: [...POS_KEYS.sales, 'list', filter],
    enabled: options.enabled ?? true,
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) =>
      unwrap(
        await api.GET('/api/v1/pos/sales', {
          params: { query: { ...filter, cursor: pageParam, limit: 50 } },
          signal,
        }),
      ),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
  });
}

/** The banner's totals over every sale and return the list's filters match (returns net out). */
export function useSalesSummary(filter: SaleFilter) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...POS_KEYS.sales, 'summary', filter],
    queryFn: async ({ signal }) =>
      unwrap(await api.GET('/api/v1/pos/sales/summary', { params: { query: filter }, signal })),
    placeholderData: keepPreviousData,
  });
}

export function useSale(id: number | null) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...POS_KEYS.sales, 'detail', id],
    enabled: id !== null,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/pos/sales/{id}', { params: { path: { id: id ?? 0 } }, signal }),
      ),
  });
}

export function useShortfalls(filter: { productId?: number; resolved?: boolean }) {
  const api = useApiClient();
  return useInfiniteQuery({
    queryKey: [...POS_KEYS.shortfalls, 'list', filter],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) =>
      unwrap(
        await api.GET('/api/v1/pos/shortfalls', {
          params: { query: { ...filter, cursor: pageParam, limit: 50 } },
          signal,
        }),
      ),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
  });
}

/** The till's F7 panel (ADR-0104): the groups and their buttons, in order. */
/** ADR-0111: the ways to pay at the till, in the till's order (inactive ones too). */
export function usePaymentTypes() {
  const api = useApiClient();
  return useQuery({
    queryKey: POS_KEYS.paymentTypes,
    queryFn: async ({ signal }) => unwrap(await api.GET('/api/v1/pos/payment-types', { signal })),
  });
}

/** ADR-0111: a till's banknote counts of a day (every recount, newest first). */
export function useDayCounts(filter: { tillId: number; day: string } | null) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...POS_KEYS.dayCounts, filter],
    enabled: filter !== null,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/pos/day-counts', {
          params: {
            query: filter ? { tillId: filter.tillId, from: filter.day, to: filter.day } : {},
          },
          signal,
        }),
      ),
  });
}

export function useQuickButtons() {
  const api = useApiClient();
  return useQuery({
    queryKey: POS_KEYS.quickButtons,
    queryFn: async ({ signal }) => unwrap(await api.GET('/api/v1/pos/quick-buttons', { signal })),
  });
}

export interface VoidFilter {
  tillId?: number;
  cashierUserId?: number;
  reason?: VoidReason;
  from?: string;
  to?: string;
}

export function useVoids(filter: VoidFilter) {
  const api = useApiClient();
  return useInfiniteQuery({
    queryKey: [...POS_KEYS.voids, 'list', filter],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) =>
      unwrap(
        await api.GET('/api/v1/pos/voids', {
          params: { query: { ...filter, cursor: pageParam, limit: 50 } },
          signal,
        }),
      ),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
  });
}

export function useVoid(id: number | null) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...POS_KEYS.voids, 'detail', id],
    enabled: id !== null,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/pos/voids/{id}', { params: { path: { id: id ?? 0 } }, signal }),
      ),
  });
}

export function usePosAttention(enabled: boolean) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...ATTENTION_KEY, 'pos'],
    queryFn: async ({ signal }) => unwrap(await api.GET('/api/v1/pos/attention', { signal })),
    enabled,
    staleTime: 30_000,
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
  });
}

/** Mutations; each refreshes what it can change. */
export function usePosMutations() {
  const api = useApiClient();
  const queryClient = useQueryClient();
  const refresh = (...keys: readonly (readonly string[])[]) =>
    Promise.all(keys.map((queryKey) => queryClient.invalidateQueries({ queryKey })));
  return {
    saveSettings: useMutation({
      mutationFn: async (body: PosSettingsPatch) =>
        unwrap(await api.PUT('/api/v1/pos/settings', { body })),
      onSuccess: () => refresh(POS_KEYS.settings),
    }),
    createNode: useMutation({
      mutationFn: async (body: EdgeNodeRequest) =>
        unwrap(await api.POST('/api/v1/pos/edge-nodes', { body })),
      onSuccess: () => refresh(POS_KEYS.nodes),
    }),
    updateNode: useMutation({
      mutationFn: async ({ id, ...body }: EdgeNodePatch & { id: number }) =>
        unwrap(await api.PUT('/api/v1/pos/edge-nodes/{id}', { params: { path: { id } }, body })),
      onSuccess: () => refresh(POS_KEYS.nodes),
    }),
    issueToken: useMutation({
      mutationFn: async (id: number) =>
        unwrap(await api.POST('/api/v1/pos/edge-nodes/{id}/token', { params: { path: { id } } })),
      onSuccess: () => refresh(POS_KEYS.nodes),
    }),
    /** ADR-0136: a one-time code a new edge links with from its kiosk. */
    linkCode: useMutation({
      mutationFn: async (id: number) =>
        unwrap(
          await api.POST('/api/v1/pos/edge-nodes/{id}/link-code', { params: { path: { id } } }),
        ),
      onSuccess: () => refresh(POS_KEYS.nodes),
    }),
    createTill: useMutation({
      mutationFn: async (body: TillRequest) =>
        unwrap(await api.POST('/api/v1/pos/tills', { body })),
      onSuccess: () => refresh(POS_KEYS.tills),
    }),
    /** Who works the till and what it sells (ADR-0124); the lists replace the old ones. */
    setTillAccess: useMutation({
      mutationFn: async ({
        id,
        ...body
      }: {
        id: number;
        cashierUserIds: number[];
        supervisorUserIds: number[];
        categoryIds: number[];
      }) =>
        unwrap(await api.PUT('/api/v1/pos/tills/{id}/access', { params: { path: { id } }, body })),
      onSuccess: () => refresh(POS_KEYS.tills),
    }),
    updateTill: useMutation({
      mutationFn: async ({ id, ...body }: TillPatch & { id: number }) =>
        unwrap(await api.PUT('/api/v1/pos/tills/{id}', { params: { path: { id } }, body })),
      onSuccess: () => refresh(POS_KEYS.tills),
    }),
    /** ADR-0289: the payment types the till offers; an empty list offers every active type. */
    setTillPaymentTypes: useMutation({
      mutationFn: async ({ id, paymentTypeIds }: { id: number; paymentTypeIds: number[] }) =>
        unwrap(
          await api.PUT('/api/v1/pos/tills/{id}/payment-types', {
            params: { path: { id } },
            body: { paymentTypeIds },
          }),
        ),
      onSuccess: () => refresh(POS_KEYS.tills),
    }),
    pairingCode: useMutation({
      mutationFn: async (id: number) =>
        unwrap(await api.POST('/api/v1/pos/tills/{id}/pairing-code', { params: { path: { id } } })),
      onSuccess: () => refresh(POS_KEYS.tills),
    }),
    setPin: useMutation({
      mutationFn: async ({
        userId,
        pin,
        tillIds,
      }: {
        userId: number;
        pin: string;
        tillIds?: number[];
      }) =>
        unwrap(
          await api.PUT('/api/v1/pos/cashiers/{userId}/pin', {
            params: { path: { userId } },
            body: { pin, tillIds },
          }),
        ),
      onSuccess: () => refresh(POS_KEYS.cashiers),
    }),
    setCashierTills: useMutation({
      mutationFn: async ({ userId, tillIds }: { userId: number; tillIds: number[] }) =>
        unwrap(
          await api.PUT('/api/v1/pos/cashiers/{userId}/tills', {
            params: { path: { userId } },
            body: { tillIds },
          }),
        ),
      onSuccess: () => refresh(POS_KEYS.cashiers),
    }),
    // ADR-0294: «Ахлах касс», the cashier's own right to the one-minute void code.
    setCashierSenior: useMutation({
      mutationFn: async ({ userId, senior }: { userId: number; senior: boolean }) =>
        unwrap(
          await api.PUT('/api/v1/pos/cashiers/{userId}/senior', {
            params: { path: { userId } },
            body: { senior },
          }),
        ),
      onSuccess: () => refresh(POS_KEYS.cashiers),
    }),
    setCashierStatus: useMutation({
      mutationFn: async ({ userId, status }: { userId: number; status: Cashier['status'] }) =>
        unwrap(
          await api.PUT('/api/v1/pos/cashiers/{userId}/status', {
            params: { path: { userId } },
            body: { status },
          }),
        ),
      onSuccess: () => refresh(POS_KEYS.cashiers),
    }),
    unlockCashier: useMutation({
      mutationFn: async (userId: number) =>
        unwrap(
          await api.POST('/api/v1/pos/cashiers/{userId}/unlock', { params: { path: { userId } } }),
        ),
      onSuccess: () => refresh(POS_KEYS.cashiers),
    }),
    /** ADR-0140: an admin closes a shift its edge can no longer close; cash as expected. */
    closeAtCentre: useMutation({
      mutationFn: async ({ id, key }: Keyed<{ id: number }>) =>
        unwrap(
          await api.POST('/api/v1/pos/shifts/{id}/close', {
            params: { path: { id }, header: idempotencyKey(key) },
            body: {},
          }),
        ),
      onSuccess: () => refresh(POS_KEYS.shifts, ATTENTION_KEY, ['finance']),
    }),
    /** A refused document again, once what blocked it is fixed (ADR-0063 #4). */
    replayRejection: useMutation({
      mutationFn: async ({ id, key }: Keyed<{ id: number }>) =>
        unwrap(
          await api.POST('/api/v1/pos/sync-rejections/{id}/replay', {
            params: { path: { id }, header: idempotencyKey(key) },
          }),
        ),
      onSuccess: () => refresh(POS_KEYS.rejections, POS_KEYS.shifts, POS_KEYS.sales, ATTENTION_KEY),
    }),
    handOver: useMutation({
      mutationFn: async ({ id, key, ...body }: Keyed<HandoverRequest & { id: number }>) =>
        unwrap(
          await api.POST('/api/v1/pos/shifts/{id}/handover', {
            params: { path: { id }, header: idempotencyKey(key) },
            body,
          }),
        ),
      onSuccess: () => refresh(POS_KEYS.shifts, ATTENTION_KEY, ['finance']),
    }),
    resolveShortfall: useMutation({
      mutationFn: async ({ id, note }: { id: number; note: string | null }) =>
        unwrap(
          await api.POST('/api/v1/pos/shortfalls/{id}/resolve', {
            params: { path: { id } },
            body: { note },
          }),
        ),
      onSuccess: () => refresh(POS_KEYS.shortfalls, POS_KEYS.sales, ATTENTION_KEY),
    }),
    reviewCredit: useMutation({
      mutationFn: async ({ id, note }: { id: number; note: string | null }) =>
        unwrap(
          await api.POST('/api/v1/pos/sales/{id}/credit-review', {
            params: { path: { id } },
            body: { note },
          }),
        ),
      onSuccess: () => refresh(POS_KEYS.sales, ATTENTION_KEY),
    }),
    // ADR-0367: the receipt leaves the ledgers for «Архив»; the lists, the day's totals and the
    // stock read it as never sold.
    deleteSale: useMutation({
      mutationFn: async ({ id, reason }: { id: number; reason: string }) =>
        unwrap(
          await api.POST('/api/v1/pos/sales/{id}/delete', {
            params: { path: { id } },
            body: { reason },
          }),
        ),
      // ADR-0382: a credit sale takes its invoice and the customer's debt with it.
      onSuccess: () =>
        refresh(
          POS_KEYS.sales,
          POS_KEYS.shifts,
          ATTENTION_KEY,
          ['finance'],
          ['inventory', 'archive'],
        ),
    }),
    savePaymentTypes: useMutation({
      mutationFn: async (body: PaymentTypesRequest) =>
        unwrap(await api.PUT('/api/v1/pos/payment-types', { body })),
      // ADR-0289: a new cash type joins the lists of the tills that have one.
      onSuccess: (types) => {
        queryClient.setQueryData(POS_KEYS.paymentTypes, types);
        return refresh(POS_KEYS.tills);
      },
    }),
    saveQuickButtons: useMutation({
      mutationFn: async (body: QuickButtonsRequest) =>
        unwrap(await api.PUT('/api/v1/pos/quick-buttons', { body })),
      // The answer is the whole saved set: the page shows it at once, without a second read.
      onSuccess: (groups) => queryClient.setQueryData(POS_KEYS.quickButtons, groups),
    }),
    devOpenShift: useMutation({
      mutationFn: async ({ key, ...body }: Keyed<DevOpenShiftRequest>) =>
        unwrap(
          await api.POST('/api/v1/pos/dev/shifts/open', {
            params: { header: idempotencyKey(key) },
            body,
          }),
        ),
      onSuccess: () => refresh(POS_KEYS.shifts, ATTENTION_KEY),
    }),
    devSale: useMutation({
      mutationFn: async ({ key, ...body }: Keyed<DevSaleRequest>) =>
        unwrap(
          await api.POST('/api/v1/pos/dev/sales', {
            params: { header: idempotencyKey(key) },
            body,
          }),
        ),
      onSuccess: () => refresh(POS_KEYS.sales, POS_KEYS.shifts, POS_KEYS.shortfalls, ['stock']),
    }),
    devCloseShift: useMutation({
      mutationFn: async ({ id, key, ...body }: Keyed<DevCloseShiftRequest & { id: number }>) =>
        unwrap(
          await api.POST('/api/v1/pos/dev/shifts/{id}/close', {
            params: { path: { id }, header: idempotencyKey(key) },
            body,
          }),
        ),
      onSuccess: () => refresh(POS_KEYS.shifts, ATTENTION_KEY, ['finance']),
    }),
  };
}
