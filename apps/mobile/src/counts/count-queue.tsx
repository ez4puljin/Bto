import { useQueryClient } from '@tanstack/react-query';
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { postCountEntry } from '../api/counts';
import { ApiProblem, problemFrom, unwrap } from '../api/problem';
import { readJson, userKey, writeJson } from '../device/storage';
import { type LaterAttempt, LaterQueue, type LaterRun } from '../later/queue';
import { useLaterRunner } from '../later/runner';
import { useSignedIn } from '../state/session';
import { type CountCatalogue } from './catalogue';
import { loadCatalogue, saveCatalogue } from './catalogue-disk';
import { COUNT_CODE_UNKNOWN, isPendingCount, type PendingCount } from './pending';

/** The kept product list is downloaded again when older than this. */
export const CATALOGUE_STALE_MS = 6 * 3600 * 1000;

interface CountQueueValue {
  /** Every number waiting on the phone, any count's. */
  pending: readonly PendingCount[];
  keep: (entry: Omit<PendingCount, 'status' | 'problem' | 'tries' | 'writtenAt'>) => Promise<void>;
  remove: (key: string) => Promise<boolean>;
  sendNow: () => Promise<LaterRun | null>;
  /** The product list kept on the phone; null before it is read or when none was downloaded. */
  catalogue: CountCatalogue | null;
  /** Downloads the list when it is missing or old and the server answers; never throws. */
  ensureCatalogue: () => void;
  /** Counts begun on the phone without the server: their numbers wait, the session opens later. */
  startedHere: ReadonlySet<number>;
  startHere: (countId: number) => void;
  forgetStarted: (countId: number) => void;
}

const CountQueueContext = createContext<CountQueueValue | null>(null);

type Attempt = LaterAttempt<PendingCount>;

const attemptOfError = (error: unknown): Attempt => {
  const problem = problemFrom(error);
  return { status: error instanceof ApiProblem ? problem.status : 0, problem };
};

/**
 * Stocktake without a connection (owner 2026-12-15): the numbers typed wait on the phone and go by
 * themselves once the server answers (ADR-0366), and the product list is kept on the phone so a
 * scan is recognised without the server. Per server and user.
 */
export function CountQueueProvider({ children }: { children: ReactNode }) {
  const { session, server, me, offline } = useSignedIn();
  const queryClient = useQueryClient();
  const key = userKey('countQueue', server, me.id);
  const startedKey = userKey('countStarted', server, me.id);

  const queue = useMemo(
    () =>
      new LaterQueue<PendingCount>({
        load: () => readJson(key),
        save: (list) => writeJson(key, list.length > 0 ? list : null),
        isEntry: isPendingCount,
        send: async (entry): Promise<Attempt> => {
          let patch: Partial<PendingCount> = {};
          let productId = entry.productId;
          let unitId = entry.unitId;
          if (productId === null || unitId === null) {
            // A code the phone did not know: the server's lookup places it (a box's code in boxes).
            try {
              const result = await session.client.GET('/api/v1/barcodes/{code}', {
                params: { path: { code: entry.code ?? '' } },
              });
              const status = result.response.status;
              if (status === 404 || status === 409 || status === 422) {
                return { status: 404, problem: { code: COUNT_CODE_UNKNOWN, status: 404 } };
              }
              const hit = unwrap(result);
              productId = hit.product.id;
              unitId = hit.unit.id;
              patch = {
                productId,
                unitId,
                name: hit.product.name,
                sku: hit.product.sku,
                unitName: hit.unit.uomName,
              };
            } catch (error) {
              return attemptOfError(error);
            }
          }
          const input = {
            key: entry.key,
            productId,
            productUnitId: unitId,
            qty: entry.qty,
            barcode: entry.code,
            videoUri: entry.videoUri,
          };
          try {
            await postCountEntry(session, entry.countId, input);
            return { status: 201, problem: null, patch };
          } catch (error) {
            const failed = attemptOfError(error);
            if (failed.problem?.code !== 'COUNT_SESSION_REQUIRED') return { ...failed, patch };
          }
          // Begun on the phone (or sent meanwhile): open the counter's session, then once more.
          try {
            unwrap(
              await session.client.POST('/api/v1/stock-counts/{id}/session', {
                params: { path: { id: entry.countId } },
              }),
            );
            await postCountEntry(session, entry.countId, input);
            return { status: 201, problem: null, patch };
          } catch (error) {
            return { ...attemptOfError(error), patch };
          }
        },
      }),
    [key, session],
  );

  const onSent = useCallback(
    () => void queryClient.invalidateQueries({ queryKey: ['counts'] }),
    [queryClient],
  );
  const { entries, sendNow } = useLaterRunner(queue, offline, onSent);

  const offlineRef = useRef(offline);
  offlineRef.current = offline;
  const keep = useCallback(
    async (entry: Omit<PendingCount, 'status' | 'problem' | 'tries' | 'writtenAt'>) => {
      await queue.add({
        ...entry,
        writtenAt: new Date().toISOString(),
        status: 'waiting',
        problem: null,
        tries: 0,
      });
      if (!offlineRef.current) void sendNow();
    },
    [queue, sendNow],
  );

  // The product list: read from the phone once, downloaded when missing or old.
  const [catalogue, setCatalogue] = useState<CountCatalogue | null>(null);
  const loading = useRef<Promise<void> | null>(null);
  const read = useRef(false);
  useEffect(() => {
    let live = true;
    void loadCatalogue(server, me.id).then((value) => {
      read.current = true;
      if (live && value) setCatalogue((current) => current ?? value);
    });
    return () => {
      live = false;
    };
  }, [server, me.id]);
  const catalogueRef = useRef(catalogue);
  catalogueRef.current = catalogue;
  const ensureCatalogue = useCallback(() => {
    if (offlineRef.current || loading.current) return;
    const have = catalogueRef.current;
    if (have && Date.now() - Date.parse(have.at) < CATALOGUE_STALE_MS) return;
    loading.current = (async () => {
      try {
        // Read the phone's copy first: it may be fresh enough.
        const stored = read.current ? have : await loadCatalogue(server, me.id);
        if (stored && Date.now() - Date.parse(stored.at) < CATALOGUE_STALE_MS) {
          setCatalogue(stored);
          return;
        }
        const fresh = unwrap(await session.client.GET('/api/v1/stock-counts/catalogue'));
        setCatalogue(fresh);
        await saveCatalogue(server, me.id, fresh).catch(() => undefined);
      } catch {
        // No server or no room: the copy in use stays; the next count screen tries again.
      } finally {
        loading.current = null;
      }
    })();
  }, [server, me.id, session]);

  // Counts begun without the server.
  const [startedHere, setStartedHere] = useState<ReadonlySet<number>>(new Set());
  useEffect(() => {
    void readJson(startedKey).then((value) => {
      if (Array.isArray(value)) {
        setStartedHere(new Set(value.filter((one): one is number => typeof one === 'number')));
      }
    });
  }, [startedKey]);
  const startHere = useCallback(
    (countId: number) => {
      setStartedHere((current) => {
        const next = new Set(current);
        next.add(countId);
        void writeJson(startedKey, [...next]);
        return next;
      });
    },
    [startedKey],
  );
  const forgetStarted = useCallback(
    (countId: number) => {
      setStartedHere((current) => {
        if (!current.has(countId)) return current;
        const next = new Set(current);
        next.delete(countId);
        void writeJson(startedKey, next.size > 0 ? [...next] : null);
        return next;
      });
    },
    [startedKey],
  );

  const value = useMemo<CountQueueValue>(
    () => ({
      pending: entries,
      keep,
      remove: (one) => queue.remove(one),
      sendNow,
      catalogue,
      ensureCatalogue,
      startedHere,
      startHere,
      forgetStarted,
    }),
    [
      entries,
      keep,
      queue,
      sendNow,
      catalogue,
      ensureCatalogue,
      startedHere,
      startHere,
      forgetStarted,
    ],
  );
  return <CountQueueContext.Provider value={value}>{children}</CountQueueContext.Provider>;
}

export function useCountQueue(): CountQueueValue {
  const value = useContext(CountQueueContext);
  if (!value) throw new Error('useCountQueue outside CountQueueProvider');
  return value;
}
