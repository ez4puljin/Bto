import type { components } from '@tugeel/api-client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSignedIn } from '../state/session';
import { unwrap } from './problem';

// The rep's «Айлчлал» (ADR-0183): today's stores from the weekly round, and a visit marked with
// what it came to.

export type RepToday = components['schemas']['RepToday'];
export type RepTodayStop = components['schemas']['RepTodayStop'];
export type VisitResult = components['schemas']['RepVisitRequest']['result'];

const TODAY = ['visits', 'today'] as const;

export function useVisitsToday() {
  const { session } = useSignedIn();
  return useQuery({
    queryKey: TODAY,
    queryFn: async () => unwrap(await session.client.GET('/api/v1/sales-rep/visits/today')),
  });
}

/** «Айлчилсан»: one visit now (one Idempotency-Key per attempt). */
export function useMarkVisit() {
  const { session } = useSignedIn();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      key: string;
      customerId: number;
      result: VisitResult;
      note: string | null;
    }) =>
      unwrap(
        await session.client.POST('/api/v1/sales-rep/visits', {
          params: { header: { 'Idempotency-Key': input.key } },
          body: { customerId: input.customerId, result: input.result, note: input.note },
        }),
      ),
    onSuccess: (data) => queryClient.setQueryData(TODAY, data),
  });
}
