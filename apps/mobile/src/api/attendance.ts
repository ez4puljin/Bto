import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type components, idempotencyKey } from '@tugeel/api-client';
import { type AttendanceKind, HR_LIMITS } from '@tugeel/shared/hr';
import { stateWith } from '../attendance/pending';
import { coordinateText, type Fix } from '../attendance/status';
import { usePunchQueue } from '../attendance/punch-queue';
import { ubDate } from '../dates/dates';
import { readJson, userKey, writeJson } from '../device/storage';
import { useSignedIn } from '../state/session';
import { unreachable } from '../later/queue';
import { problemFrom, unwrap } from './problem';
import { sendJpeg } from './send-jpeg';

// «Ирц» (ADR-0131): the signed-in person's own attendance — today, a month's days, and the punch.
// Every write refreshes `['attendance']`.

export type MyAttendance = components['schemas']['MyAttendance'];
export type AttendanceDay = components['schemas']['AttendanceDay'];
export type AttendanceEvent = components['schemas']['AttendanceEvent'];
export type AttendanceSite = components['schemas']['AttendanceSite'];
export type AttendancePunchRequest = components['schemas']['AttendancePunchRequest'];

/**
 * Today's state, events and figures, the schedule and the person's work sites. Every answer is kept
 * on the phone: without the server (ADR-0366) the last one stands in, so the sites are known for a
 * punch kept on the phone (a copy from another day starts the day empty). The state follows the
 * punches still waiting on the phone; `fromPhone` says the server did not answer. `offline` says the
 * server did not answer at all (whether or not a copy stands in): the screens then say so calmly
 * instead of an error, and «Ирлээ» still keeps its punch on the phone (2026-12-18).
 */
export function useMyAttendance() {
  const { session, server, me, offline: signedOffline } = useSignedIn();
  const keptKey = userKey('attendance', server, me.id);
  const { pending } = usePunchQueue();
  const query = useQuery({
    queryKey: ['attendance', 'me'],
    queryFn: async () => {
      const data = unwrap(await session.client.GET('/api/v1/hr/attendance/me'));
      void writeJson(keptKey, data);
      return data;
    },
    staleTime: 15_000,
    refetchOnMount: true,
  });
  const kept = useQuery({
    queryKey: ['attendance', 'kept', keptKey],
    queryFn: async () => (await readJson(keptKey)) as MyAttendance | null,
    enabled: query.data === undefined,
    staleTime: Infinity,
    networkMode: 'always',
  });
  const offline =
    query.data === undefined &&
    query.isError &&
    (signedOffline || unreachable(problemFrom(query.error)));
  const fromPhone = offline && kept.data != null;
  const base = query.data ?? (fromPhone && kept.data ? keptForToday(kept.data) : undefined);
  const data = base ? { ...base, state: stateWith(base.state, pending) } : undefined;
  return Object.assign({}, query, { data, fromPhone, offline });
}

/** A copy kept on another day: the same sites and schedule, nothing punched yet. */
function keptForToday(kept: MyAttendance): MyAttendance {
  const today = ubDate(new Date().toISOString());
  if (kept.today === today) return kept;
  return {
    ...kept,
    today,
    now: new Date().toISOString(),
    state: null,
    todayEvents: [],
    day: {
      ...kept.day,
      firstIn: null,
      lastOut: null,
      workedMinutes: 0,
      lateMinutes: 0,
      openIn: false,
    },
  };
}

/** One month's days (`YYYY-MM`), newest first. */
export function useMyDays(month: string) {
  const { session } = useSignedIn();
  return useQuery({
    queryKey: ['attendance', 'days', month],
    queryFn: async () =>
      unwrap(
        await session.client.GET('/api/v1/hr/attendance/me/days', {
          params: { query: { month } },
        }),
      ),
    staleTime: 15_000,
  });
}

/** «Ирсэн» or «явсан» from inside a work site: the server checks the radius and the fix. */
export function usePunch() {
  const { session } = useSignedIn();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (body: AttendancePunchRequest) =>
      unwrap(await session.client.POST('/api/v1/hr/attendance/punch', { body })),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['attendance'] }),
  });
}

// «Цагийн хүсэлт» (ADR-0144): the person's own time requests — leave, trips, overtime, a missed
// punch — the types HR keeps, the send and the take-back. Every write refreshes `['attendance']`.

export type TimeRequest = components['schemas']['HrTimeRequest'];
export type RequestType = components['schemas']['HrRequestType'];
export type TimeRequestCreate = components['schemas']['HrTimeRequestCreate'];

export function useRequestTypes() {
  const { session } = useSignedIn();
  return useQuery({
    queryKey: ['attendance', 'request-types'],
    queryFn: async () => unwrap(await session.client.GET('/api/v1/hr/request-types')),
    staleTime: 5 * 60_000,
  });
}

export function useMyRequests() {
  const { session } = useSignedIn();
  return useQuery({
    queryKey: ['attendance', 'requests'],
    queryFn: async () => unwrap(await session.client.GET('/api/v1/hr/requests/mine')),
    staleTime: 15_000,
    refetchOnMount: true,
  });
}

/** Sends a request; the key is kept by the form so a retried send is answered once. */
export function useSendRequest() {
  const { session } = useSignedIn();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ key, body }: { key: string; body: TimeRequestCreate }) =>
      unwrap(
        await session.client.POST('/api/v1/hr/requests', {
          body,
          params: { header: { 'Idempotency-Key': key } },
        }),
      ),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['attendance'] }),
  });
}

/** Takes back a pending request. */
export function useCancelRequest() {
  const { session } = useSignedIn();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (id: number) =>
      unwrap(
        await session.client.POST('/api/v1/hr/requests/{id}/cancel', {
          params: { path: { id } },
        }),
      ),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['attendance'] }),
  });
}

// «Өөр хүний ирц» (ADR-0398): a person without a phone, registered from this one with their photo.

export type AttendanceColleague = components['schemas']['AttendanceColleague'];

/** Everybody employed but the caller, and who is in now. */
export function useAttendanceColleagues() {
  const { session } = useSignedIn();
  return useQuery({
    queryKey: ['attendance', 'colleagues'],
    queryFn: async () => unwrap(await session.client.GET('/api/v1/hr/attendance/colleagues')),
    staleTime: 15_000,
    refetchOnMount: true,
  });
}

/** Sends the photo, then the punch; both need the server, so nothing is kept on the phone. */
export function usePhotoPunch() {
  const { session } = useSignedIn();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (punch: {
      key: string;
      userId: number;
      kind: AttendanceKind;
      fix: Fix;
      shot: { uri: string; width: number; height: number };
    }) => {
      const fileId = await sendJpeg(
        session,
        'hr.punch_upload',
        punch.shot,
        HR_LIMITS.punchPhotoSide,
      );
      return unwrap(
        await session.client.POST('/api/v1/hr/attendance/photo-punches', {
          params: { header: idempotencyKey(punch.key) },
          body: {
            userId: punch.userId,
            kind: punch.kind,
            lat: coordinateText(punch.fix.lat),
            lng: coordinateText(punch.fix.lng),
            accuracyM: punch.fix.accuracyM,
            fileId,
          },
        }),
      );
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['attendance'] }),
  });
}
