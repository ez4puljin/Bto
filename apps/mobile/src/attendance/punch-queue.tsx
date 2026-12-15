import { useQueryClient } from '@tanstack/react-query';
import * as Crypto from 'expo-crypto';
import { createContext, type ReactNode, useCallback, useContext, useMemo, useState } from 'react';
import type { AttendanceKind } from '@tugeel/shared/hr';
import type { AttendanceEvent } from '../api/attendance';
import { problemFrom, problemOf, unwrap } from '../api/problem';
import { unreachable } from '../later/queue';
import { readJson, userKey, writeJson } from '../device/storage';
import { LaterQueue, type LaterRun } from '../later/queue';
import { useLaterRunner } from '../later/runner';
import { useSignedIn } from '../state/session';
import { elapsedOf, isPendingPunch, type PendingPunch } from './pending';

/** This app run: the steady clock's readings are comparable only inside one. */
const APP_RUN = Crypto.randomUUID();

const steadyNow = (): number =>
  typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();

export interface PunchPlace {
  lat: string;
  lng: string;
  accuracyM: number | null;
}

interface PunchQueueValue {
  /** The punches kept on the phone, oldest first (waiting and refused). */
  pending: readonly PendingPunch[];
  /** Keeps a punch pressed without the server and tries to send it at once. */
  keep: (kind: AttendanceKind, place: PunchPlace) => Promise<void>;
  remove: (key: string) => Promise<boolean>;
  sendNow: () => Promise<LaterRun | null>;
}

const NONE: PunchQueueValue = {
  pending: [],
  keep: () => Promise.resolve(),
  remove: () => Promise.resolve(false),
  sendNow: () => Promise.resolve(null),
};

const PunchQueueContext = createContext<PunchQueueValue>(NONE);

/**
 * «Ирсэн» / «Явсан» pressed while the phone cannot reach the server (owner 2026-12-15): the punch
 * is kept on the phone with its place and the moment of the press, and sent by itself once the
 * server answers (ADR-0366). Per server and user (`bto.punches.v1:<server>:<userId>`).
 */
export function PunchQueueProvider({ children }: { children: ReactNode }) {
  const { session, server, me, offline } = useSignedIn();
  const queryClient = useQueryClient();
  const key = userKey('punches', server, me.id);

  const queue = useMemo(
    () =>
      new LaterQueue<PendingPunch>({
        load: () => readJson(key),
        save: (list) => writeJson(key, list.length > 0 ? list : null),
        isEntry: isPendingPunch,
        send: async (punch) => {
          const { elapsedMs, clock } = elapsedOf(punch, {
            wall: Date.now(),
            mono: steadyNow(),
            run: APP_RUN,
          });
          try {
            // Each send measures the time again, so each goes under its own key; the server answers a
            // punch that already arrived (its answer lost) with the event it holds (ADR-0366).
            const result = await session.client.POST('/api/v1/hr/attendance/punch/offline', {
              params: { header: { 'Idempotency-Key': Crypto.randomUUID() } },
              body: {
                kind: punch.kind,
                lat: punch.lat,
                lng: punch.lng,
                accuracyM: punch.accuracyM,
                elapsedMs,
                clock,
              },
            });
            const status = result.response.status;
            return {
              status,
              problem: status >= 200 && status < 300 ? null : problemOf(result.error, status),
            };
          } catch {
            return { status: 0, problem: null };
          }
        },
      }),
    [key, session],
  );

  const onSent = useCallback(
    () => void queryClient.invalidateQueries({ queryKey: ['attendance'] }),
    [queryClient],
  );
  const { entries, sendNow } = useLaterRunner(queue, offline, onSent);

  const keep = useCallback(
    async (kind: AttendanceKind, place: PunchPlace) => {
      await queue.add({
        key: Crypto.randomUUID(),
        writtenAt: new Date().toISOString(),
        status: 'waiting',
        problem: null,
        tries: 0,
        kind,
        lat: place.lat,
        lng: place.lng,
        accuracyM: place.accuracyM,
        mono: steadyNow(),
        run: APP_RUN,
      });
      // Without a connection the session's return starts the run.
      if (!offline) void sendNow();
    },
    [queue, sendNow, offline],
  );

  const value = useMemo<PunchQueueValue>(
    () => ({ pending: entries, keep, remove: (one) => queue.remove(one), sendNow }),
    [entries, keep, queue, sendNow],
  );
  return <PunchQueueContext.Provider value={value}>{children}</PunchQueueContext.Provider>;
}

export function usePunchQueue(): PunchQueueValue {
  return useContext(PunchQueueContext);
}

/** What a press came to: on the server, or kept on the phone to be sent. */
export type PunchResult = { kept: false; event: AttendanceEvent } | { kept: true };

/**
 * A press of «Ирсэн» / «Явсан» at a place the phone has checked: sent at once when the session is
 * online and nothing older waits; kept on the phone when there is no connection (or the request
 * found none). A refusal of the server is thrown as before.
 */
export function usePunchAction(): {
  press: (kind: AttendanceKind, place: PunchPlace) => Promise<PunchResult>;
  busy: boolean;
} {
  const { session, offline } = useSignedIn();
  const queryClient = useQueryClient();
  const { pending, keep } = usePunchQueue();
  const [busy, setBusy] = useState(false);
  const waiting = pending.some((one) => one.status === 'waiting');
  const press = useCallback(
    async (kind: AttendanceKind, place: PunchPlace): Promise<PunchResult> => {
      // Punches go in the order they were pressed: behind an older one still waiting.
      if (offline || waiting) {
        await keep(kind, place);
        return { kept: true };
      }
      setBusy(true);
      try {
        const event = unwrap(
          await session.client.POST('/api/v1/hr/attendance/punch', { body: { kind, ...place } }),
        );
        return { kept: false, event };
      } catch (error) {
        if (!unreachable(problemFrom(error))) throw error;
        await keep(kind, place);
        return { kept: true };
      } finally {
        setBusy(false);
        void queryClient.invalidateQueries({ queryKey: ['attendance'] });
      }
    },
    [offline, waiting, keep, session, queryClient],
  );
  return { press, busy };
}
