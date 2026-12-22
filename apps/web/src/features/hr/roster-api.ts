import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { components } from '@tugeel/api-client';
import { useApiClient } from '@/app/api-client-context';
import { unwrap } from '@/lib/problem';
import { HR_KEYS } from './api';

/*
 * «Ээлжийн хуваарь» (ADR-0391): the roster of the people one leads, the named shifts and the swaps.
 * Keys under ['hr', …], so a write of the attendance pages refreshes them too.
 */

type Schemas = components['schemas'];
export type HrRosterBoard = Schemas['HrRosterBoard'];
export type HrRosterPerson = Schemas['HrRosterPerson'];
export type HrRosterCell = Schemas['HrRosterCell'];
export type HrRosterShift = Schemas['HrRosterShift'];
export type HrRosterCellRequest = Schemas['HrRosterCellRequest'];
export type HrShiftSwap = Schemas['HrShiftSwap'];

const ROSTER_KEYS = {
  board: ['hr', 'roster'] as const,
  swaps: ['hr', 'shift-swaps'] as const,
};

export interface RosterRange {
  from: string;
  to: string;
}

function useBoardQuery() {
  const api = useApiClient();
  return (range: RosterRange) => ({
    queryKey: [...ROSTER_KEYS.board, range],
    queryFn: async ({ signal }: { signal: AbortSignal }) =>
      unwrap(await api.GET('/api/v1/hr/roster', { params: { query: range }, signal })),
  });
}

export function useRoster(range: RosterRange) {
  const query = useBoardQuery();
  return useQuery({ ...query(range), placeholderData: keepPreviousData });
}

/** Another week's roster, read once to copy from. */
export function useReadRoster() {
  const query = useBoardQuery();
  const queryClient = useQueryClient();
  return (range: RosterRange) => queryClient.fetchQuery(query(range));
}

/** The swaps of the people one leads: the open ones, or the last two hundred. */
export function useTeamSwaps(open: boolean) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...ROSTER_KEYS.swaps, open],
    placeholderData: keepPreviousData,
    queryFn: async ({ signal }) =>
      unwrap(await api.GET('/api/v1/hr/shift-swaps', { params: { query: { open } }, signal })),
  });
}

export function useRosterMutations() {
  const api = useApiClient();
  const queryClient = useQueryClient();
  const refresh = () => queryClient.invalidateQueries({ queryKey: HR_KEYS.all });
  return {
    save: useMutation({
      mutationFn: async (cells: HrRosterCellRequest[]) => {
        unwrap(await api.PUT('/api/v1/hr/roster', { body: { cells } }));
      },
      onSuccess: refresh,
    }),
    saveShifts: useMutation({
      mutationFn: async (shifts: HrRosterShift[]) =>
        unwrap(await api.PUT('/api/v1/hr/roster/shifts', { body: { shifts } })),
      onSuccess: refresh,
    }),
    decideSwap: useMutation({
      mutationFn: async ({ id, ...body }: { id: number; approve: boolean; note: string | null }) =>
        unwrap(
          await api.POST('/api/v1/hr/shift-swaps/{id}/decision', {
            params: { path: { id } },
            body,
          }),
        ),
      onSuccess: refresh,
    }),
  };
}
