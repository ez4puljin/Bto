/** The browser is asked for a quiet moment, but not for longer than this. */
const LATEST_MS = 3000;

/** Runs `work` once the browser has nothing better to do; the returned function calls it off. */
export function whenIdle(work: () => void): () => void {
  // Safari has no requestIdleCallback.
  if (typeof window.requestIdleCallback !== 'function') {
    const timer = window.setTimeout(work, LATEST_MS);
    return () => window.clearTimeout(timer);
  }
  const id = window.requestIdleCallback(work, { timeout: LATEST_MS });
  return () => window.cancelIdleCallback(id);
}
