import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { components } from '@tugeel/api-client';
import { KPI_RATING_LIMITS } from '@tugeel/shared/payroll';
import { unwrap } from '../api/problem';
import { sendJpeg } from '../api/send-jpeg';
import { useSignedIn } from '../state/session';

// «KPI-ийн үнэлгээ» (ADR-0385): what this person rates, saving ratings with photos, and the ratings
// others gave this person.

export type RatingEntry = components['schemas']['PayrollRatingEntry'];
export type RatingInput = components['schemas']['PayrollRatingEntryRequest'];
export type RatingPhoto = components['schemas']['PayrollRatingPhoto'];

const KEY = ['payroll', 'ratings'] as const;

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

/** A month of what this person rates. */
export function useMyRatings(month: string) {
  const { session } = useSignedIn();
  return useQuery({
    queryKey: [...KEY, 'mine', month],
    queryFn: async () =>
      unwrap(
        await session.client.GET('/api/v1/payroll/ratings/mine', { params: { query: { month } } }),
      ),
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

export function useSaveRatings() {
  const { session } = useSignedIn();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (ratings: RatingInput[]) =>
      unwrap(await session.client.PUT('/api/v1/payroll/ratings', { body: { ratings } })),
    onSettled: () => queryClient.invalidateQueries({ queryKey: KEY }),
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
