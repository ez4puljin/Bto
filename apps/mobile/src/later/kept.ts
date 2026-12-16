import { useQuery } from '@tanstack/react-query';
import { readJson } from '../device/storage';

/**
 * The last answer of a screen's query kept on the phone (ADR-0366): when the server does not
 * answer and nothing is in memory (the app was closed), the kept one stands in. `fromPhone` says so.
 */
export function useKeptFallback<T>(
  storageKey: string,
  primary: { data: T | undefined; isError: boolean },
): { data: T | undefined; fromPhone: boolean } {
  const kept = useQuery({
    queryKey: ['kept', storageKey],
    queryFn: async () => ((await readJson(storageKey)) as T | null) ?? null,
    enabled: primary.data === undefined && primary.isError,
    staleTime: Infinity,
    networkMode: 'always',
  });
  const fromPhone = primary.data === undefined && primary.isError && kept.data != null;
  return { data: primary.data ?? (fromPhone ? (kept.data ?? undefined) : undefined), fromPhone };
}
