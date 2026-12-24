import {
  dehydrate,
  type DehydratedState,
  hydrate,
  type InfiniteData,
  type QueryClient,
} from '@tanstack/react-query';
import { BUILD_ID } from '../config/build-id';
import { readJson, userKey, writeJson } from '../device/storage';

// What «Оргил» shows when the server does not answer (ADR-0397): the store's last answers — the
// home, the products it looked at, the checkout's choices, its orders — in app storage under
// `bto.kept.v1:<server>:<account>`. Never money (balance, invoices, payments, the statement), a
// quote or the chat. Gone at «Гарах» and when the session ends.

/** At most this much JSON: Android reads no longer value back, a browser keeps about 5 million. */
export const KEPT_MAX_CHARS = 800_000;
/** A long list keeps its first pages. */
const KEPT_PAGES = 5;
const WRITE_EVERY_MS = 5_000;

/** The answers the app cannot open or send an order without: kept before any list. */
const FIRST = ['me', 'checkout', 'categories', 'contacts', 'bank-accounts'];

/** How early an answer is kept: 0 the basics, 1 the home, 2 the rest; null never. */
export function keptRank(key: readonly unknown[]): number | null {
  const [root, name, part] = key;
  if (root !== 'customer' || typeof name !== 'string') return null;
  if (FIRST.includes(name)) return 0;
  if (name === 'products') {
    if (part === 'count' || part === 'section-count') return null;
    return part === 'home' ? 1 : 2;
  }
  return name === 'orders' && part !== 'count' ? 2 : null;
}

const isInfinite = (data: unknown): data is InfiniteData<unknown> =>
  typeof data === 'object' &&
  data !== null &&
  Array.isArray((data as InfiniteData<unknown>).pages) &&
  Array.isArray((data as InfiniteData<unknown>).pageParams);

/** The answers to store, the most needed and the newest first, within `max` characters. */
export function keptOf(client: QueryClient, max = KEPT_MAX_CHARS): DehydratedState['queries'] {
  const all = dehydrate(client, {
    shouldDehydrateMutation: () => false,
    shouldDehydrateQuery: (query) =>
      query.state.status !== 'pending' &&
      query.state.data !== undefined &&
      keptRank(query.queryKey) !== null,
  }).queries;
  const rank = (query: (typeof all)[number]) => keptRank(query.queryKey) ?? 2;
  const kept: typeof all = [];
  let used = 0;
  for (const query of [...all].sort(
    (a, b) => rank(a) - rank(b) || b.state.dataUpdatedAt - a.state.dataUpdatedAt,
  )) {
    const data = query.state.data;
    const row = {
      ...query,
      // A failed refresh keeps the last answer, not its error.
      state: {
        ...query.state,
        status: 'success' as const,
        error: null,
        fetchStatus: 'idle' as const,
        data: isInfinite(data)
          ? {
              pages: data.pages.slice(0, KEPT_PAGES),
              pageParams: data.pageParams.slice(0, KEPT_PAGES),
            }
          : data,
      },
    };
    const size = JSON.stringify(row).length;
    if (used + size > max) continue;
    used += size;
    kept.push(row);
  }
  return kept;
}

const keyOf = (server: string, accountId: number) => userKey('kept', server, accountId);

/** Puts the stored answers back; another build's are left out (their shape may have changed). */
export async function restoreKeptQueries(
  client: QueryClient,
  server: string,
  accountId: number,
): Promise<void> {
  const stored = (await readJson(keyOf(server, accountId))) as {
    build?: unknown;
    queries?: unknown;
  } | null;
  if (stored?.build !== BUILD_ID || !Array.isArray(stored.queries)) return;
  hydrate(client, { mutations: [], queries: stored.queries as DehydratedState['queries'] });
}

/** Stores the answers a few seconds after they change; returns how to stop. */
export function keepQueries(client: QueryClient, server: string, accountId: number): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const stop = client.getQueryCache().subscribe((event) => {
    if (timer !== null || event.type !== 'updated' || event.action.type !== 'success') return;
    if (keptRank(event.query.queryKey as readonly unknown[]) === null) return;
    timer = setTimeout(() => {
      timer = null;
      void writeJson(keyOf(server, accountId), { build: BUILD_ID, queries: keptOf(client) });
    }, WRITE_EVERY_MS);
  });
  return () => {
    stop();
    if (timer !== null) clearTimeout(timer);
  };
}

/** At «Гарах» and when the server ended the session: nothing of the shop stays on the phone. */
export async function forgetKeptQueries(server: string, accountId: number): Promise<void> {
  await writeJson(keyOf(server, accountId), null);
}
