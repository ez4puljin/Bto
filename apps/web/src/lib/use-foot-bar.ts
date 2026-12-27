import { useEffect, useSyncExternalStore } from 'react';

/** What stands at the foot of the screen, each by its height as CSS takes it. */
const bars = new Map<object, string>();
const listeners = new Set<() => void>();
const tell = () => {
  for (const listener of listeners) listener();
};

/**
 * A bar of this height stands at the foot of the screen, so toasts rise above it; the returned
 * function takes it away. Told to the Toaster alone: a custom property on the root would have the
 * browser work out the style of every element again (on a sales board, a quarter of a second on a
 * weak PC each time the first card is ticked).
 */
export function standAtFoot(height: string): () => void {
  const bar = {};
  bars.set(bar, height);
  tell();
  return () => {
    bars.delete(bar);
    tell();
  };
}

/** While a bar stands at the foot of the screen, toasts rise above it. */
export function useFootBar(present = true) {
  useEffect(() => (present ? standAtFoot('4.5rem') : undefined), [present]);
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
/** The latest bar's. */
const height = () => [...bars.values()].at(-1) ?? '0rem';

/** The room the bars take, for the Toaster. */
export const useFootSpace = () => useSyncExternalStore(subscribe, height, height);
