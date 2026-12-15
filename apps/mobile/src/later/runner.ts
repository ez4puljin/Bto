import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import { retryDelay } from '../outbox/backoff';
import type { LaterEntry, LaterQueue, LaterRun } from './queue';

const NONE: readonly never[] = [];

/**
 * Sends a queue by itself (ADR-0366), as the rep's outbox does: at start, as soon as the session is
 * online again, back in the foreground, and on a timer while entries wait (30 s growing to 2 min).
 * Never while the session knows it has no connection, except from `sendNow`.
 */
export function useLaterRunner<E extends LaterEntry>(
  queue: LaterQueue<E>,
  offline: boolean,
  onSent: () => void,
): { entries: readonly E[]; sendNow: () => Promise<LaterRun | null> } {
  const entries = useSyncExternalStore(queue.subscribe, queue.getSnapshot, () => NONE);
  const offlineRef = useRef(offline);
  offlineRef.current = offline;
  const onSentRef = useRef(onSent);
  onSentRef.current = onSent;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tries = useRef(0);
  const alive = useRef(true);
  const runRef = useRef<(force: boolean) => Promise<LaterRun | null>>(() => Promise.resolve(null));

  const run = useCallback(
    async (force: boolean): Promise<LaterRun | null> => {
      if (!alive.current) return null;
      if (!force && offlineRef.current) return null;
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
      const report = await queue.run();
      if (!alive.current) return report;
      if (report.sent > 0) {
        tries.current = 0;
        onSentRef.current();
      }
      if (queue.hasWaiting() && report.stopped) {
        timer.current = setTimeout(() => void runRef.current(false), retryDelay(tries.current));
        tries.current += 1;
      } else {
        tries.current = 0;
      }
      return report;
    },
    [queue],
  );
  runRef.current = run;

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      queue.dispose();
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
    };
  }, [queue]);

  // At start, and each time the session is online again.
  useEffect(() => {
    if (offline) return;
    void run(false);
  }, [offline, run]);

  // Back in the foreground.
  useEffect(() => {
    const watch = AppState.addEventListener('change', (next) => {
      if (next === 'active') void run(false);
    });
    return () => watch.remove();
  }, [run]);

  const sendNow = useCallback(() => {
    tries.current = 0;
    return run(true);
  }, [run]);

  return { entries, sendNow };
}
