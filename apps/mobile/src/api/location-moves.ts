import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { components } from '@tugeel/api-client';
import { useSignedIn } from '../state/session';
import { unwrap } from './problem';

// «Хөдөлгөөн батлах» (ADR-0371): the moves one of my locations has still to confirm, one move,
// and a location's confirmation. Moves are made on the web; the app only confirms.

type Schemas = components['schemas'];
export type LocationMove = Schemas['LocationMoveDetail'];
export type LocationMoveLine = Schemas['LocationMoveLine'];
export type LocationMoveSignoff = Schemas['LocationMoveSignoff'];
export type LocationMoveSummary = Schemas['LocationMoveSummary'];

const KEY = ['location-moves'] as const;

/** The sent moves a location of mine has still to confirm, newest first. */
export function useMovesToConfirm() {
  const { session } = useSignedIn();
  return useQuery({
    queryKey: [...KEY, 'mine'],
    queryFn: async () =>
      unwrap(
        await session.client.GET('/api/v1/location-moves', {
          params: { query: { mine: true, limit: 100 } },
        }),
      ).data,
  });
}

export function useLocationMove(id: number) {
  const { session } = useSignedIn();
  return useQuery({
    queryKey: [...KEY, 'one', id],
    queryFn: async () =>
      unwrap(await session.client.GET('/api/v1/location-moves/{id}', { params: { path: { id } } })),
  });
}

export function useConfirmMove() {
  const { session } = useSignedIn();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      id: number;
      key: string;
      warehouseId: number;
      side: LocationMoveSignoff['side'];
      lines: { lineId: number; qty: string }[];
    }) =>
      unwrap(
        await session.client.POST('/api/v1/location-moves/{id}/confirm', {
          params: { path: { id: input.id }, header: { 'Idempotency-Key': input.key } },
          body: { warehouseId: input.warehouseId, side: input.side, lines: input.lines },
        }),
      ),
    onSuccess: (move) => {
      queryClient.setQueryData([...KEY, 'one', move.id], move);
      void queryClient.invalidateQueries({ queryKey: [...KEY, 'mine'] });
    },
    // Moved on meanwhile (posted, taken back to a draft): read it again.
    onError: () => void queryClient.invalidateQueries({ queryKey: KEY }),
  });
}
