import { useCallback, useRef } from 'react';
import { useSearchParams } from 'react-router';

/**
 * The URL keeps a page's filters and its open record (`?invoice=`, `?shift=`; ADR-0066 replaces
 * the copies of these two helpers in each page).
 */

/** `?…` with one parameter set (or removed when empty), the others kept: a row's link to its panel. */
export function hrefWithParam(
  params: URLSearchParams,
  key: string,
  value: string | null | undefined,
): string {
  const next = new URLSearchParams(params);
  if (value) next.set(key, value);
  else next.delete(key);
  return `?${next.toString()}`;
}

/**
 * Sets or clears one search parameter in place (no new history entry), keeping the others. Two
 * calls in one event both land (a single day sets `from` and `to`): each call starts from the
 * last one's result, not from the render's parameters, which React Router would hand to both.
 */
export function useSetParam(): (key: string, value: string | null | undefined) => void {
  const [params, setParams] = useSearchParams();
  const latest = useRef(params);
  latest.current = params;
  return useCallback(
    (key, value) => {
      const next = new URLSearchParams(latest.current);
      if (value) next.set(key, value);
      else next.delete(key);
      latest.current = next;
      setParams(next, { replace: true });
    },
    [setParams],
  );
}
