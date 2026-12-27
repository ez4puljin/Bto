import { useLayoutEffect, useRef, useState } from 'react';

/** What a screen lets its rows do: named functions. */
type Actions = Record<string, (...args: never[]) => void>;

/**
 * The same object on every render, whose functions run those of the latest one. A list hands it to
 * its memoised rows: a new closure on every render would draw all of them again (on the sales
 * boards, hundreds of cards for one tick). For events only, never called while rendering.
 */
export function useStableActions<T extends Actions>(actions: T): T {
  const latest = useRef(actions);
  useLayoutEffect(() => {
    latest.current = actions;
  });
  const [stable] = useState(
    () =>
      Object.fromEntries(
        Object.keys(actions).map((name) => [
          name,
          (...args: never[]) => latest.current[name]?.(...args),
        ]),
      ) as T,
  );
  return stable;
}
