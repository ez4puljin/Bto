import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type components, idempotencyKey } from '@tugeel/api-client';
import type { FacilityRating } from '@tugeel/shared';
import { useApiClient } from '@/app/api-client-context';
import { unwrap } from '@/lib/problem';

export type CleaningMonth = components['schemas']['FacilityCleaningMonthDto'];
export type CleaningRow = components['schemas']['FacilityCleaningRowDto'];
export type CleaningCell = components['schemas']['FacilityCleaningCellDto'];

/** The month's cleaning ratings by cleaner (owner 2026-12-02); `month` is YYYY-MM. */
export function useCleaningMonth(month: string) {
  const api = useApiClient();
  return useQuery({
    queryKey: ['facility', 'cleaning-month', month],
    placeholderData: keepPreviousData,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/facility/cleaning/month', { params: { query: { month } }, signal }),
      ),
  });
}

export type MediaUsage = components['schemas']['FacilityMediaUsageDto'];
export type MediaMonth = components['schemas']['FacilityMediaMonthDto'];
export type MediaRange = components['schemas']['FacilityMediaRangeDto'];

/** What the kept pictures and videos weigh, by month (ADR-0312). */
export function useMediaUsage() {
  const api = useApiClient();
  return useQuery({
    queryKey: ['facility', 'media', 'usage'],
    queryFn: async ({ signal }) =>
      unwrap(await api.GET('/api/v1/facility/media/usage', { signal })),
  });
}

/** What a cleanup of these days and kinds would let go; asked only for a whole range. */
export function useMediaInRange(range: MediaRange | null) {
  const api = useApiClient();
  return useQuery({
    queryKey: ['facility', 'media', 'range', range],
    enabled: range !== null,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/facility/media/range', {
          params: { query: range ?? { from: '', to: '', kinds: [] } },
          signal,
        }),
      ),
  });
}

/** The admin's cleanup: the files of the days and kinds leave the server's disk at once. */
export function usePurgeMedia() {
  const api = useApiClient();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (range: MediaRange) =>
      unwrap(await api.POST('/api/v1/facility/media/purge', { body: range })),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['facility', 'media'] }),
  });
}

export type HandoverDay = components['schemas']['FacilityHandoverDto'];
export type HandoverReview = components['schemas']['FacilityReviewDto'];
export type FacilityPhoto = components['schemas']['FacilityPhotoDto'];

/** A day's handover sheet: the reviews given and every seller's counter videos and photos. */
export function useHandoverDay(date: string) {
  const api = useApiClient();
  return useQuery({
    queryKey: ['facility', 'handover', date],
    placeholderData: keepPreviousData,
    queryFn: async ({ signal }) =>
      unwrap(await api.GET('/api/v1/facility/handover', { params: { query: { date } }, signal })),
  });
}

export type EquipmentMonth = components['schemas']['FacilityEquipmentMonthDto'];
export type EquipmentCheck = components['schemas']['FacilityEquipmentCheckDto'];
export type EquipmentItem = components['schemas']['FacilityEquipmentItemDto'];
export type EquipmentItemInput = components['schemas']['FacilityEquipmentItemRequestDto'];
const EQUIPMENT = ['facility', 'equipment'] as const;

/** The camera operators' weekly equipment checks of a month (ADR-0393). */
export function useEquipmentMonth(month: string) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...EQUIPMENT, 'month', month],
    placeholderData: keepPreviousData,
    queryFn: async ({ signal }) =>
      unwrap(await api.GET('/api/v1/facility/equipment', { params: { query: { month } }, signal })),
  });
}

/** What is checked, the archived ones too. */
export function useEquipmentItems() {
  const api = useApiClient();
  return useQuery({
    queryKey: [...EQUIPMENT, 'items'],
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/facility/equipment/items', {
          params: { query: { includeArchived: 'true' } },
          signal,
        }),
      ),
  });
}

export function useEquipmentMutations() {
  const api = useApiClient();
  const queryClient = useQueryClient();
  const onSuccess = () => queryClient.invalidateQueries({ queryKey: EQUIPMENT });
  return {
    decide: useMutation({
      mutationFn: async (input: {
        id: number;
        status: 'CONFIRMED' | 'RETURNED';
        note: string | null;
      }) =>
        unwrap(
          await api.PUT('/api/v1/facility/equipment/checks/{id}/decision', {
            params: { path: { id: input.id } },
            body: { status: input.status, note: input.note },
          }),
        ),
      onSuccess,
    }),
    saveItem: useMutation({
      mutationFn: async ({
        id,
        key,
        ...body
      }: EquipmentItemInput & { id: number | null; key: string }) =>
        unwrap(
          id === null
            ? await api.POST('/api/v1/facility/equipment/items', {
                params: { header: idempotencyKey(key) },
                body,
              })
            : await api.PUT('/api/v1/facility/equipment/items/{id}', {
                params: { path: { id } },
                body,
              }),
        ),
      onSuccess,
    }),
  };
}

/** The organiser's rating of a counter video, part of the seller's KPI (ADR-0392). */
export function useRateShelf() {
  const api = useApiClient();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: { id: number; rating: FacilityRating; note: string | null }) =>
      unwrap(
        await api.PUT('/api/v1/facility/photos/{id}/rating', {
          params: { path: { id: input.id } },
          body: { rating: input.rating, note: input.note },
        }),
      ),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['facility', 'handover'] }),
  });
}
