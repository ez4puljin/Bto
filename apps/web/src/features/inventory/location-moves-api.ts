import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { type components, idempotencyKey } from '@tugeel/api-client';
import { useApiClient } from '@/app/api-client-context';
import { unwrap } from '@/lib/problem';

// «Хөдөлгөөн» (ADR-0371): goods already moved, each line with its own source and destination,
// confirmed by both sides before the stock moves. Every write answers the whole move.

type Schemas = components['schemas'];
export type LocationMoveDetail = Schemas['LocationMoveDetail'];
export type LocationMoveLine = Schemas['LocationMoveLine'];
export type LocationMoveSignoff = Schemas['LocationMoveSignoff'];
export type LocationMoveSummary = Schemas['LocationMoveSummary'];
export type LocationMoveStatus = LocationMoveDetail['status'];
export type LocationMoveStage = LocationMoveDetail['stage'];
export type LocationMoveSide = LocationMoveSignoff['side'];
export type LocationMoveLineInput = Schemas['LocationMoveLineInputDto'];

const KEY = ['location-moves'] as const;

export function useLocationMoves(filter: { status?: LocationMoveStatus; mine?: boolean }) {
  const api = useApiClient();
  return useInfiniteQuery({
    queryKey: [...KEY, 'list', filter],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) =>
      unwrap(
        await api.GET('/api/v1/location-moves', {
          params: {
            query: {
              status: filter.status,
              mine: filter.mine ? true : undefined,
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

/** One move; read again on focus, as the other locations confirm from their own screens. */
export function useLocationMove(id: number) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...KEY, 'one', id],
    queryFn: async ({ signal }) =>
      unwrap(await api.GET('/api/v1/location-moves/{id}', { params: { path: { id } }, signal })),
    refetchOnWindowFocus: true,
    refetchInterval: 30_000,
  });
}

export function useLocationMoveLocations() {
  const api = useApiClient();
  return useQuery({
    queryKey: [...KEY, 'locations'],
    queryFn: async ({ signal }) =>
      unwrap(await api.GET('/api/v1/location-moves/locations', { signal })),
    staleTime: 5 * 60_000,
  });
}

/** A write that answers the whole move: the move's query takes it, the lists are read again. */
function useWrite<T>(fn: (input: T) => Promise<LocationMoveDetail>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: (detail: LocationMoveDetail) => {
      queryClient.setQueryData([...KEY, 'one', detail.id], detail);
      void queryClient.invalidateQueries({ queryKey: [...KEY, 'list'] });
    },
  });
}

export function useLocationMoveMutations() {
  const api = useApiClient();
  return {
    create: useWrite(async (input: { key: string }) =>
      unwrap(
        await api.POST('/api/v1/location-moves', {
          params: { header: idempotencyKey(input.key) },
          body: {},
        }),
      ),
    ),
    addLine: useWrite(async (input: { id: number; line: LocationMoveLineInput }) =>
      unwrap(
        await api.POST('/api/v1/location-moves/{id}/lines', {
          params: { path: { id: input.id } },
          body: input.line,
        }),
      ),
    ),
    updateLine: useWrite(
      async (input: {
        lineId: number;
        patch: { sourceWarehouseId?: number; destWarehouseId?: number; qty?: string };
      }) =>
        unwrap(
          await api.PATCH('/api/v1/location-moves/lines/{lineId}', {
            params: { path: { lineId: input.lineId } },
            body: input.patch,
          }),
        ),
    ),
    removeLine: useWrite(async (input: { lineId: number }) =>
      unwrap(
        await api.DELETE('/api/v1/location-moves/lines/{lineId}', {
          params: { path: { lineId: input.lineId } },
        }),
      ),
    ),
    update: useWrite(async (input: { id: number; note: string | null }) =>
      unwrap(
        await api.PATCH('/api/v1/location-moves/{id}', {
          params: { path: { id: input.id } },
          body: { note: input.note },
        }),
      ),
    ),
    send: useWrite(async (input: { id: number }) =>
      unwrap(
        await api.POST('/api/v1/location-moves/{id}/send', { params: { path: { id: input.id } } }),
      ),
    ),
    reopen: useWrite(async (input: { id: number }) =>
      unwrap(
        await api.POST('/api/v1/location-moves/{id}/reopen', {
          params: { path: { id: input.id } },
        }),
      ),
    ),
    cancel: useWrite(async (input: { id: number; reason: string | null }) =>
      unwrap(
        await api.POST('/api/v1/location-moves/{id}/cancel', {
          params: { path: { id: input.id } },
          body: { reason: input.reason },
        }),
      ),
    ),
    confirm: useWrite(
      async (input: {
        id: number;
        key: string;
        warehouseId: number;
        side: LocationMoveSide;
        lines: { lineId: number; qty: string }[];
      }) =>
        unwrap(
          await api.POST('/api/v1/location-moves/{id}/confirm', {
            params: { path: { id: input.id }, header: idempotencyKey(input.key) },
            body: { warehouseId: input.warehouseId, side: input.side, lines: input.lines },
          }),
        ),
    ),
    withdraw: useWrite(async (input: { id: number; warehouseId: number; side: LocationMoveSide }) =>
      unwrap(
        await api.POST('/api/v1/location-moves/{id}/withdraw', {
          params: { path: { id: input.id } },
          body: { warehouseId: input.warehouseId, side: input.side },
        }),
      ),
    ),
  };
}
