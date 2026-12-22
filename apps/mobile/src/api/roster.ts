import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { components } from '@tugeel/api-client';
import { addDays } from '@tugeel/shared/time';
import { useSignedIn } from '../state/session';
import { unwrap } from './problem';

// «Миний ээлж» and «Хүсэлт шийдэх» (ADR-0391): the person's own shifts, swapping them with a
// colleague, and what the one who leads them decides. Every write refreshes `['attendance']`, where
// the day's schedule also lives.

export type RosterCell = components['schemas']['HrRosterCell'];
export type RosterColleague = components['schemas']['HrRosterColleague'];
export type ShiftSwap = components['schemas']['HrShiftSwap'];
export type ShiftSwapRequest = components['schemas']['HrShiftSwapRequest'];

/** How far ahead «Миний ээлж» reads: five weeks, within the server's six. */
const DAYS_AHEAD = 34;

/** Whether this person decides for others, and what waits for them; two minutes old at most. */
export function useTeamStatus() {
  const { session } = useSignedIn();
  return useQuery({
    queryKey: ['attendance', 'team', 'status'],
    queryFn: async () => unwrap(await session.client.GET('/api/v1/hr/team/status')),
    staleTime: 60_000,
    refetchInterval: 120_000,
  });
}

/** The person's own shifts from today on. */
export function useMyRoster(today: string) {
  const { session } = useSignedIn();
  return useQuery({
    queryKey: ['attendance', 'roster', today],
    queryFn: async () =>
      unwrap(
        await session.client.GET('/api/v1/hr/roster/mine', {
          params: { query: { from: today, to: addDays(today, DAYS_AHEAD) } },
        }),
      ),
    staleTime: 15_000,
    refetchOnMount: true,
  });
}

/** Whom this person may swap with, and what each works on that date. */
export function useColleagues(date: string | null) {
  const { session } = useSignedIn();
  return useQuery({
    queryKey: ['attendance', 'roster', 'colleagues', date],
    enabled: date !== null,
    queryFn: async () =>
      unwrap(
        await session.client.GET('/api/v1/hr/roster/colleagues', {
          params: { query: { date: date ?? '' } },
        }),
      ),
    staleTime: 15_000,
  });
}

/** The swaps this person asked for or was asked for, newest first. */
export function useMySwaps() {
  const { session } = useSignedIn();
  return useQuery({
    queryKey: ['attendance', 'swaps', 'mine'],
    queryFn: async () => unwrap(await session.client.GET('/api/v1/hr/shift-swaps/mine')),
    staleTime: 15_000,
    refetchOnMount: true,
  });
}

/** The undecided swaps of the people this person leads. */
export function useTeamSwaps() {
  const { session } = useSignedIn();
  return useQuery({
    queryKey: ['attendance', 'swaps', 'team'],
    queryFn: async () =>
      unwrap(
        await session.client.GET('/api/v1/hr/shift-swaps', { params: { query: { open: true } } }),
      ),
    staleTime: 15_000,
    refetchOnMount: true,
  });
}

/** The undecided time requests of the people this person leads. */
export function useTeamRequests() {
  const { session } = useSignedIn();
  return useQuery({
    queryKey: ['attendance', 'requests', 'team'],
    queryFn: async () =>
      unwrap(
        await session.client.GET('/api/v1/hr/requests', {
          params: { query: { status: 'PENDING' } },
        }),
      ),
    staleTime: 15_000,
    refetchOnMount: true,
  });
}

/** Asks a colleague for a swap; the form keeps the key, so a retried send is answered once. */
export function useSendSwap() {
  const { session } = useSignedIn();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ key, body }: { key: string; body: ShiftSwapRequest }) =>
      unwrap(
        await session.client.POST('/api/v1/hr/shift-swaps', {
          body,
          params: { header: { 'Idempotency-Key': key } },
        }),
      ),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['attendance'] }),
  });
}

/** Agrees to a colleague's swap or refuses it. */
export function useAnswerSwap() {
  const { session } = useSignedIn();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, agree }: { id: number; agree: boolean }) =>
      unwrap(
        await session.client.POST('/api/v1/hr/shift-swaps/{id}/answer', {
          params: { path: { id } },
          body: { agree },
        }),
      ),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['attendance'] }),
  });
}

/** Takes back a swap one asked for. */
export function useCancelSwap() {
  const { session } = useSignedIn();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (id: number) =>
      unwrap(
        await session.client.POST('/api/v1/hr/shift-swaps/{id}/cancel', {
          params: { path: { id } },
        }),
      ),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['attendance'] }),
  });
}

export interface Decision {
  kind: 'swap' | 'request';
  id: number;
  approve: boolean;
  note: string | null;
}

/** The leader's word on a swap or on a time request. */
export function useDecide() {
  const { session } = useSignedIn();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ kind, id, approve, note }: Decision) => {
      const options = { params: { path: { id } }, body: { approve, note } };
      if (kind === 'swap') {
        unwrap(await session.client.POST('/api/v1/hr/shift-swaps/{id}/decision', options));
      } else {
        unwrap(await session.client.POST('/api/v1/hr/requests/{id}/decision', options));
      }
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['attendance'] }),
  });
}
