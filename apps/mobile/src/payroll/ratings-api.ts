import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { components } from '@tugeel/api-client';
import { KPI_RATING_LIMITS } from '@tugeel/shared/payroll';
import { unwrap } from '../api/problem';
import { sendJpeg } from '../api/send-jpeg';
import { useSignedIn } from '../state/session';
import { type RatingsScope, withRatings } from './ratings-logic';

// «KPI-ийн үнэлгээ» (ADR-0385): what this person rates (HR: everyone's), saving ratings with photos,
// and the ratings others gave this person.

export type RatingsMonth = components['schemas']['PayrollRatingsMonth'];
export type RatingEntry = components['schemas']['PayrollRatingEntry'];
export type RatingInput = components['schemas']['PayrollRatingEntryRequest'];
export type RatingPhoto = components['schemas']['PayrollRatingPhoto'];

const KEY = ['payroll', 'ratings'] as const;
const GIVEN = [...KEY, 'given'] as const;
const SAVING = [...KEY, 'save'] as const;

/** Whether this person rates anyone, and how many ratings wait; two minutes old at most. */
export function useRatingsStatus() {
  const { session } = useSignedIn();
  return useQuery({
    queryKey: [...KEY, 'status'],
    queryFn: async () => unwrap(await session.client.GET('/api/v1/payroll/ratings/status')),
    staleTime: 60_000,
    refetchInterval: 120_000,
  });
}

/** A month of what this person rates, or of everyone's ratings (HR). */
export function useRatingsMonth(month: string, scope: RatingsScope) {
  const { session } = useSignedIn();
  return useQuery({
    queryKey: [...GIVEN, scope, month],
    queryFn: async (): Promise<RatingsMonth> => {
      const params = { query: { month } };
      return scope === 'ALL'
        ? unwrap(await session.client.GET('/api/v1/payroll/ratings', { params }))
        : unwrap(await session.client.GET('/api/v1/payroll/ratings/mine', { params }));
    },
    refetchOnMount: true,
  });
}

/** A month of the ratings this person got, newest first. */
export function useReceivedRatings(month: string) {
  const { session } = useSignedIn();
  return useQuery({
    queryKey: [...KEY, 'received', month],
    queryFn: async () =>
      unwrap(
        await session.client.GET('/api/v1/payroll/me/ratings', { params: { query: { month } } }),
      ),
    refetchOnMount: true,
  });
}

/** Saves ratings; the lists show them at once and go back if the server refuses. */
export function useSaveRatings() {
  const { session, me } = useSignedIn();
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: SAVING,
    mutationFn: async (ratings: RatingInput[]) =>
      unwrap(await session.client.PUT('/api/v1/payroll/ratings', { body: { ratings } })),
    onMutate: async (ratings) => {
      await queryClient.cancelQueries({ queryKey: GIVEN });
      const before = queryClient.getQueriesData<RatingsMonth>({ queryKey: GIVEN });
      const by = { name: me.fullName, at: new Date().toISOString() };
      queryClient.setQueriesData<RatingsMonth>({ queryKey: GIVEN }, (month) =>
        month ? withRatings(month, ratings, by) : month,
      );
      return { before };
    },
    onError: (_error, _ratings, context) => {
      for (const [key, month] of context?.before ?? []) queryClient.setQueryData(key, month);
    },
    // Several ratings pressed one after another: the lists are read again after the last one, so an
    // earlier answer never takes back a button pressed since.
    onSettled: () =>
      queryClient.isMutating({ mutationKey: SAVING }) === 1
        ? queryClient.invalidateQueries({ queryKey: KEY })
        : undefined,
  });
}

/** A photo for a rating about to be saved, from the app's own camera. */
export function useSendRatingPhoto() {
  const { session } = useSignedIn();
  return useMutation({
    mutationFn: async (input: { key: string; uri: string; width: number; height: number }) => {
      const fileId = await sendJpeg(
        session,
        'payroll.rating_upload',
        input,
        KPI_RATING_LIMITS.photoSide,
      );
      return unwrap(
        await session.client.POST('/api/v1/payroll/ratings/photos', {
          params: { header: { 'Idempotency-Key': input.key } },
          body: { fileId },
        }),
      );
    },
  });
}
