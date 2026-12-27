import { useSyncExternalStore } from 'react';

let waiting = 0;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
const isWaiting = () => waiting > 0;

/** One opened page more (or less) whose code is on its way (`app/lazy-page`). */
export function countWaiting(change: 1 | -1) {
  waiting += change;
  for (const listener of listeners) listener();
}

/**
 * An opened page's code is on its way. The page before it stays on the screen till then, but is
 * done with: it takes no press (`inert`), or the button that led here could be pressed twice.
 */
export const usePageLoading = () => useSyncExternalStore(subscribe, isWaiting, isWaiting);
