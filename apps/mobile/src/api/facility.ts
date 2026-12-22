import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { components } from '@tugeel/api-client';
import { FACILITY_PHOTO_SIDE, type FacilityPhotoKind, type FacilityRating } from '@tugeel/shared';
import { useSignedIn } from '../state/session';
import { unwrap } from './problem';
import { sendJpeg } from './send-jpeg';

// «Орчны хяналт» (ADR-0271): the floor organiser's day sheet and ratings, the cleaner's photos, and
// what the app keeps reminding of.

type Schemas = components['schemas'];
export type FacilityDay = Schemas['FacilityDayDto'];
export type FacilityDayPoint = Schemas['FacilityDayPointDto'];
export type FacilityPhoto = Schemas['FacilityPhotoDto'];
export type FacilityStatus = Schemas['FacilityStatusDto'];
export type FacilityTask = Schemas['FacilityTaskDto'];
export type FacilityHandover = Schemas['FacilityHandoverDto'];
export type FacilityReview = Schemas['FacilityReviewDto'];
export type FacilitySeller = Schemas['FacilitySellerDto'];
export type FacilityCleaningDay = Schemas['FacilityCleaningDayDto'];

const KEY = ['facility'] as const;

/** The reminders' counts; a minute old at most while a screen shows them. */
export function useFacilityStatus(enabled: boolean) {
  const { session } = useSignedIn();
  return useQuery({
    queryKey: [...KEY, 'status'],
    queryFn: async () => unwrap(await session.client.GET('/api/v1/facility/status')),
    enabled,
    staleTime: 30_000,
    refetchInterval: 60_000,
  });
}

/** One day's sheet; today when `date` is null. */
export function useFacilityDay(date: string | null) {
  const { session } = useSignedIn();
  return useQuery({
    queryKey: [...KEY, 'day', date ?? 'today'],
    queryFn: async () =>
      unwrap(
        await session.client.GET('/api/v1/facility/day', {
          params: { query: date ? { date } : {} },
        }),
      ),
  });
}

export function useSaveReadings() {
  const { session } = useSignedIn();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      date: string;
      readings: { pointId: number; value: string; note?: string | null }[];
    }) =>
      unwrap(
        await session.client.PUT('/api/v1/facility/day/{date}/readings', {
          params: { path: { date: input.date } },
          body: { readings: input.readings },
        }),
      ),
    onSuccess: (day) => {
      queryClient.setQueryData([...KEY, 'day', day.date], day);
      queryClient.setQueryData([...KEY, 'day', 'today'], day);
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: [...KEY, 'status'] }),
  });
}

export function useFacilityPhoto(id: number) {
  const { session } = useSignedIn();
  return useQuery({
    queryKey: [...KEY, 'photo', id],
    queryFn: async () =>
      unwrap(
        await session.client.GET('/api/v1/facility/photos/{id}', { params: { path: { id } } }),
      ),
  });
}

export function useRatePhoto() {
  const { session } = useSignedIn();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: { id: number; rating: FacilityRating; note?: string | null }) =>
      unwrap(
        await session.client.PUT('/api/v1/facility/photos/{id}/rating', {
          params: { path: { id: input.id } },
          body: { rating: input.rating, note: input.note ?? null },
        }),
      ),
    onSuccess: (photo) => queryClient.setQueryData([...KEY, 'photo', photo.id], photo),
    onSettled: () => queryClient.invalidateQueries({ queryKey: KEY }),
  });
}

/** The points and the tasks; the archived ones too for the organiser's task list. */
export function useFacilitySetup(includeArchived = false) {
  const { session } = useSignedIn();
  return useQuery({
    queryKey: [...KEY, 'setup', includeArchived],
    queryFn: async () =>
      unwrap(
        await session.client.GET('/api/v1/facility/setup', {
          params: { query: includeArchived ? { includeArchived: 'true' } : {} },
        }),
      ),
  });
}

/** A cleaning task added or changed by the organiser (owner 2026-12-02). */
export function useSaveTask() {
  const { session } = useSignedIn();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      id: number | null;
      key: string;
      name: string;
      sortOrder: number;
      active: boolean;
    }) => {
      const body = { name: input.name, sortOrder: input.sortOrder, active: input.active };
      return input.id === null
        ? unwrap(
            await session.client.POST('/api/v1/facility/tasks', {
              params: { header: { 'Idempotency-Key': input.key } },
              body,
            }),
          )
        : unwrap(
            await session.client.PUT('/api/v1/facility/tasks/{id}', {
              params: { path: { id: input.id } },
              body,
            }),
          );
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: KEY }),
  });
}

/** The organiser's cleaning photos of a day (today when `date` is null), one cleaner's or all. */
export function useCleaningDay(date: string | null, takenBy: number | null) {
  const { session } = useSignedIn();
  return useQuery({
    queryKey: [...KEY, 'cleaning', date ?? 'today', takenBy ?? 'all'],
    queryFn: async () =>
      unwrap(
        await session.client.GET('/api/v1/facility/cleaning', {
          params: {
            query: {
              ...(date ? { date } : {}),
              ...(takenBy !== null ? { takenBy } : {}),
            },
          },
        }),
      ),
    placeholderData: (previous) => previous,
  });
}

/** The cleaner's own photos of today. */
export function useMyPhotos() {
  const { session } = useSignedIn();
  return useQuery({
    queryKey: [...KEY, 'mine'],
    queryFn: async () => unwrap(await session.client.GET('/api/v1/facility/photos/mine')),
  });
}

/**
 * A photo the in-app camera just took: scaled to FACILITY_PHOTO_SIDE on its long side and saved as
 * a small JPEG on the phone, uploaded at once, then handed to the server, which stamps its own date
 * and time on it. Nothing here can take a picture from the gallery.
 */
export function useSendPhoto() {
  const { session } = useSignedIn();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      key: string;
      /** CLEANING when left out: a cleaner's task photo. */
      kind?: FacilityPhotoKind;
      taskId?: number;
      uri: string;
      width: number;
      height: number;
      shotAt: string;
    }) => {
      const fileId = await sendJpeg(session, 'facility.photo_upload', input, FACILITY_PHOTO_SIDE);
      return unwrap(
        await session.client.POST('/api/v1/facility/photos', {
          params: { header: { 'Idempotency-Key': input.key } },
          body: {
            fileId,
            kind: input.kind ?? 'CLEANING',
            taskId: input.taskId,
            deviceTakenAt: input.shotAt,
          },
        }),
      );
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: KEY }),
  });
}

/** The organiser's handover sheet of a day (ADR-0273); today when `date` is null. */
export function useHandover(date: string | null) {
  const { session } = useSignedIn();
  return useQuery({
    queryKey: [...KEY, 'handover', date ?? 'today'],
    queryFn: async () =>
      unwrap(
        await session.client.GET('/api/v1/facility/handover', {
          params: { query: date ? { date } : {} },
        }),
      ),
  });
}

export function useSaveReview() {
  const { session } = useSignedIn();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      sellerId: number;
      scores: { criterionId: number; rating: FacilityRating }[];
      note: string | null;
      photoIds: number[];
    }) => unwrap(await session.client.PUT('/api/v1/facility/handover/reviews', { body: input })),
    onSettled: () => queryClient.invalidateQueries({ queryKey: KEY }),
  });
}

/** A seller's counter photos of today, for the organiser at the handover. */
export function useShelfPhotos(sellerId: number) {
  const { session } = useSignedIn();
  return useQuery({
    queryKey: [...KEY, 'shelf', sellerId],
    queryFn: async () =>
      unwrap(
        await session.client.GET('/api/v1/facility/handover/shelf', {
          params: { query: { sellerId } },
        }),
      ),
  });
}

/** The seller's own reviews, newest first. */
export function useMyReviews() {
  const { session } = useSignedIn();
  return useQuery({
    queryKey: [...KEY, 'myReviews'],
    queryFn: async () => unwrap(await session.client.GET('/api/v1/facility/handover/mine')),
  });
}

/** The seller's own counter videos of the last weeks with their rating and its reason. */
export function useMyRatedVideos() {
  const { session } = useSignedIn();
  return useQuery({
    queryKey: [...KEY, 'my-rated-videos'],
    queryFn: async () => unwrap(await session.client.GET('/api/v1/facility/handover/mine/videos')),
  });
}

// «Төхөөрөмжийн шалгалт» (ADR-0393).

export type EquipmentCheck = Schemas['FacilityEquipmentCheckDto'];
export type EquipmentAnswerInput = Schemas['FacilityEquipmentAnswerInputDto'];

/** The camera operator's own sheet: the week to fill now and what they sent before. */
export function useMyEquipment() {
  const { session } = useSignedIn();
  return useQuery({
    queryKey: [...KEY, 'equipment', 'mine'],
    queryFn: async () => unwrap(await session.client.GET('/api/v1/facility/equipment/mine')),
  });
}

export function useSendEquipment() {
  const { session } = useSignedIn();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      weekDate: string;
      answers: EquipmentAnswerInput[];
      note: string | null;
    }) =>
      unwrap(
        await session.client.PUT('/api/v1/facility/equipment/mine/{weekDate}', {
          params: { path: { weekDate: input.weekDate } },
          body: { answers: input.answers, note: input.note },
        }),
      ),
    onSettled: () => queryClient.invalidateQueries({ queryKey: KEY }),
  });
}

/** A month's checks by person and week, for the organiser; `null` is the running week's month. */
export function useEquipmentMonth(month: string | null) {
  const { session } = useSignedIn();
  return useQuery({
    queryKey: [...KEY, 'equipment', 'month', month ?? 'current'],
    queryFn: async () =>
      unwrap(
        await session.client.GET('/api/v1/facility/equipment', {
          params: { query: month ? { month } : {} },
        }),
      ),
  });
}

export function useDecideEquipment() {
  const { session } = useSignedIn();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      id: number;
      status: 'CONFIRMED' | 'RETURNED';
      note: string | null;
    }) =>
      unwrap(
        await session.client.PUT('/api/v1/facility/equipment/checks/{id}/decision', {
          params: { path: { id: input.id } },
          body: { status: input.status, note: input.note },
        }),
      ),
    onSettled: () => queryClient.invalidateQueries({ queryKey: KEY }),
  });
}
