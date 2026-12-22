import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { type components, idempotencyKey } from '@tugeel/api-client';
import type { StoreReceivingDeleteReason } from '@tugeel/shared';
import { File } from 'expo-file-system';
import { useSignedIn } from '../state/session';
import { ApiProblem, NETWORK, problemOf, unwrap } from './problem';

// «Бараа хүлээн авалт» (ADR-0272): the supermarket seller's delivery notes (a supplier, the
// scanned products with their quantity and price, the note's photo) and the floor organizer's
// review. Every write refreshes `['store-receivings']`.

type Schemas = components['schemas'];
export type StoreReceivingSummary = Schemas['StoreReceivingSummary'];
export type StoreReceivingDetail = Schemas['StoreReceivingDetail'];
export type StoreReceivingLine = Schemas['StoreReceivingLine'];
export type StoreReceivingStatus = StoreReceivingSummary['status'];

const KEY = ['store-receivings'] as const;
const PAGE = 30;

/** The STORE warehouses in the caller's scope and what the caller may do. */
export function useStoreReceivingContext() {
  const { session } = useSignedIn();
  return useQuery({
    queryKey: [...KEY, 'context'],
    queryFn: async () => unwrap(await session.client.GET('/api/v1/store-receivings/context')),
    staleTime: 60_000,
  });
}

/** The organizer's notes waiting for review and the seller's returned ones: the menu's count. */
export function useStoreReceivingCounts(enabled: boolean) {
  const { session } = useSignedIn();
  return useQuery({
    queryKey: [...KEY, 'counts'],
    queryFn: async () => unwrap(await session.client.GET('/api/v1/store-receivings/counts')),
    enabled,
    refetchInterval: 120_000,
  });
}

export function useStoreReceivings(status: StoreReceivingStatus | null) {
  const { session } = useSignedIn();
  return useInfiniteQuery({
    queryKey: [...KEY, 'list', status],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam }) =>
      unwrap(
        await session.client.GET('/api/v1/store-receivings', {
          params: {
            query: {
              ...(status !== null ? { status } : {}),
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

export function useStoreReceiving(id: number | null) {
  const { session } = useSignedIn();
  return useQuery({
    queryKey: [...KEY, 'detail', id],
    queryFn: async () =>
      unwrap(
        await session.client.GET('/api/v1/store-receivings/{id}', {
          params: { path: { id: id ?? 0 } },
        }),
      ),
    enabled: id !== null,
  });
}

/** Active suppliers by name or code, for the picker. */
export function useReceivingSuppliers(q: string, enabled: boolean) {
  const { session } = useSignedIn();
  return useQuery({
    queryKey: [...KEY, 'suppliers', q],
    queryFn: async () =>
      unwrap(
        await session.client.GET('/api/v1/suppliers', {
          params: { query: { ...(q ? { q } : {}), status: 'ACTIVE', limit: 30 } },
        }),
      ).data,
    enabled,
  });
}

/** Products by name, code or barcode, for adding a line without the camera. */
export function useReceivingProducts(q: string) {
  const { session } = useSignedIn();
  return useQuery({
    queryKey: [...KEY, 'products', q],
    queryFn: async () =>
      unwrap(
        await session.client.GET('/api/v1/products/lookup', {
          params: { query: { q, limit: 20 } },
        }),
      ),
    enabled: q.length >= 2,
    placeholderData: keepPreviousData,
  });
}

export function useStoreReceivingWrites() {
  const { session } = useSignedIn();
  const queryClient = useQueryClient();
  const done = () => void queryClient.invalidateQueries({ queryKey: KEY });
  const path = (id: number) => ({ params: { path: { id } } });

  const create = useMutation({
    mutationFn: async ({ key, body }: { key: string; body: Schemas['CreateStoreReceivingDto'] }) =>
      unwrap(
        await session.client.POST('/api/v1/store-receivings', {
          params: { header: idempotencyKey(key) },
          body,
        }),
      ),
    onSuccess: done,
  });
  const update = useMutation({
    mutationFn: async ({ id, body }: { id: number; body: Schemas['UpdateStoreReceivingDto'] }) =>
      unwrap(await session.client.PATCH('/api/v1/store-receivings/{id}', { ...path(id), body })),
    onSuccess: done,
  });
  const putLine = useMutation({
    mutationFn: async ({ id, body }: { id: number; body: Schemas['PutStoreReceivingLineDto'] }) =>
      unwrap(
        await session.client.PUT('/api/v1/store-receivings/{id}/lines', { ...path(id), body }),
      ),
    onSuccess: done,
  });
  const deleteLine = useMutation({
    mutationFn: async ({
      id,
      lineId,
      reason,
    }: {
      id: number;
      lineId: number;
      reason?: StoreReceivingDeleteReason;
    }) =>
      unwrap(
        await session.client.DELETE('/api/v1/store-receivings/{id}/lines/{lineId}', {
          params: { path: { id, lineId }, query: reason ? { reason } : {} },
        }),
      ),
    onSuccess: done,
  });
  const step = useMutation({
    mutationFn: async ({ id, step }: { id: number; step: 'submit' | 'approve' | 'cancel' }) => {
      if (step === 'approve') {
        return unwrap(await session.client.POST('/api/v1/store-receivings/{id}/approve', path(id)));
      }
      if (step === 'cancel') {
        return unwrap(await session.client.POST('/api/v1/store-receivings/{id}/cancel', path(id)));
      }
      return unwrap(await session.client.POST('/api/v1/store-receivings/{id}/submit', path(id)));
    },
    onSuccess: done,
  });
  const returnToSeller = useMutation({
    mutationFn: async ({ id, reason }: { id: number; reason: string }) =>
      unwrap(
        await session.client.POST('/api/v1/store-receivings/{id}/return', {
          ...path(id),
          body: { reason },
        }),
      ),
    onSuccess: done,
  });

  /** The note's photo straight from its file, as a private upload; its file id. */
  const uploadPhoto = async (uri: string): Promise<number> => {
    const file = new File(uri);
    const issued = unwrap(
      await session.client.POST('/api/v1/files/presign', {
        body: { kind: 'inventory.receipt_note', contentType: 'image/jpeg', sizeBytes: file.size },
      }),
    );
    const url = issued.uploadUrl.startsWith('/')
      ? `${session.server}${issued.uploadUrl}`
      : issued.uploadUrl;
    let result: { status: number; body: string };
    try {
      result = await file.upload(url, { httpMethod: 'PUT', headers: issued.headers });
    } catch {
      throw new ApiProblem(NETWORK);
    }
    if (result.status < 200 || result.status >= 300) {
      throw new ApiProblem(problemOf(jsonOf(result.body), result.status));
    }
    return issued.fileId;
  };

  return { create, update, putLine, deleteLine, step, returnToSeller, uploadPhoto };
}

/** A refusal's body as JSON, or null when it is none. */
function jsonOf(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

// The day's receivings (ADR-0307): the floor organizer opens a day on the web; the sellers pick an
// open day here, choose a supplier in it and scan its goods into that supplier's receiving.

export type StoreReceivingBatchSummary = Schemas['StoreReceivingBatchSummary'];
export type StoreReceivingBatchDetail = Schemas['StoreReceivingBatchDetail'];

/** The open days of the caller's stores, newest first. */
export function useOpenReceivingDays() {
  const { session } = useSignedIn();
  return useQuery({
    queryKey: [...KEY, 'days', 'OPEN'],
    queryFn: async () =>
      unwrap(
        await session.client.GET('/api/v1/store-receiving-batches', {
          params: { query: { status: 'OPEN', limit: 20 } },
        }),
      ),
  });
}

export function useReceivingDay(id: number | null) {
  const { session } = useSignedIn();
  return useQuery({
    queryKey: [...KEY, 'day', id],
    enabled: id !== null,
    queryFn: async () =>
      unwrap(
        await session.client.GET('/api/v1/store-receiving-batches/{id}', {
          params: { path: { id: id ?? 0 } },
        }),
      ),
  });
}

/** Starts or joins a supplier in an open day: the receiving its goods go into. */
export function useOpenDaySupplier() {
  const { session } = useSignedIn();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ dayId, supplierId }: { dayId: number; supplierId: number }) =>
      unwrap(
        await session.client.POST('/api/v1/store-receiving-batches/{id}/suppliers', {
          params: { path: { id: dayId } },
          body: { supplierId },
        }),
      ),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: KEY }),
  });
}

/**
 * A product scanned straight into an open day (owner 2026-12-09): the server puts it under its
 * supplier (or «Нийлүүлэгч тодорхойгүй») and answers where it went.
 */
export function useDayLineWrites() {
  const { session } = useSignedIn();
  const queryClient = useQueryClient();
  const done = () => void queryClient.invalidateQueries({ queryKey: KEY });
  const scan = useMutation({
    mutationFn: async ({
      dayId,
      body,
    }: {
      dayId: number;
      body: { productUnitId: number; qty: string; unitPrice: string };
    }) =>
      unwrap(
        await session.client.POST('/api/v1/store-receiving-batches/{id}/lines', {
          params: { path: { id: dayId } },
          body,
        }),
      ),
    onSuccess: done,
  });
  const move = useMutation({
    mutationFn: async ({
      dayId,
      lineId,
      supplierId,
    }: {
      dayId: number;
      lineId: number;
      supplierId: number;
    }) =>
      unwrap(
        await session.client.POST('/api/v1/store-receiving-batches/{id}/lines/{lineId}/move', {
          params: { path: { id: dayId, lineId } },
          body: { supplierId },
        }),
      ),
    onSuccess: done,
  });
  return { scan, move };
}
