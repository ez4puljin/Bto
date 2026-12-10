import { keepPreviousData, useInfiniteQuery } from '@tanstack/react-query';
import type { components } from '@tugeel/api-client';
import { useSignedIn } from '../state/session';
import { unwrap } from './problem';

// «Үлдэгдэл» (owner 2026-12-10): a store seller's own location — every product it holds, and what
// moved there. Both read the stock routes every signed-in user has; the screen asks only for the
// stores of the seller's own scope (`GET /transfer-requests/context`).

type Schemas = components['schemas'];
export type StockRow = Schemas['ProductStock'];
export type StockMovement = Schemas['StockMovement'];
export type MovementDocType = 'GR' | 'GI' | 'TR' | 'ADJ' | 'ST' | 'CN' | 'POS' | 'CV';

const PAGE = 40;

/**
 * The location's products page by page, in the catalog's order: those holding stock, or with `q`
 * (already debounced) whatever the name, code or barcode finds. The first page tells the total.
 */
export function useLocationStock(warehouseId: number | null, q: string) {
  const { session } = useSignedIn();
  return useInfiniteQuery({
    queryKey: ['stock', 'location', warehouseId, q],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam }) =>
      unwrap(
        await session.client.POST('/api/v1/stock/query', {
          body: {
            warehouseId: warehouseId ?? 0,
            ...(q ? { q } : { inStock: true }),
            ...(pageParam ? { cursor: pageParam } : {}),
            limit: PAGE,
          },
        }),
      ),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
    enabled: warehouseId !== null,
  });
}

export interface MovementsQuery {
  warehouseId: number;
  productId?: number;
  docType?: MovementDocType;
  from?: string;
  to?: string;
}

/** What moved at the location, newest first; with a product, each row tells the balance after it. */
export function useLocationMovements(query: MovementsQuery | null) {
  const { session } = useSignedIn();
  return useInfiniteQuery({
    queryKey: ['stock', 'movements', query],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam }) =>
      unwrap(
        await session.client.GET('/api/v1/stock/movements', {
          params: {
            query: {
              ...(query ?? { warehouseId: 0 }),
              ...(pageParam ? { cursor: pageParam } : {}),
              limit: PAGE,
            },
          },
        }),
      ),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
    enabled: query !== null,
  });
}
