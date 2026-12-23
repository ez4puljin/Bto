import { keepPreviousData, useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import type { components } from '@tugeel/api-client';
import { useSignedIn } from '../state/session';
import { maySeeAllStock } from '../state/phase';
import { ALL_LOCATIONS, stockLocations } from '../stock/locations';
import { unwrap } from './problem';
import { useTransferContext } from './transfers';

// «Үлдэгдэл» (owner 2026-12-10): a store seller's own location — every product it holds, and what
// moved there. Both read the stock routes every signed-in user has; the screen asks only for the
// stores of the seller's own scope (`GET /transfer-requests/context`), or for every warehouse and
// hall with `inventory.stock.all` (owner 2026-12-23, the warehouse lead).

type Schemas = components['schemas'];
export type StockRow = Schemas['ProductStock'];
export type StockMovement = Schemas['StockMovement'];
export type MovementDocType = 'GR' | 'GI' | 'TR' | 'ADJ' | 'ST' | 'CN' | 'POS' | 'CV';

const PAGE = 40;

/**
 * The locations this person may look at, the server's today, and the names of the warehouses a
 * row tells when all of them are shown at once (goods on the way too).
 */
export function useStockLocations() {
  const { t } = useTranslation();
  const { session, me } = useSignedIn();
  const all = maySeeAllStock(me);
  const context = useTransferContext();
  const warehouses = useQuery({
    queryKey: ['stock', 'warehouses'],
    queryFn: async () => unwrap(await session.client.GET('/api/v1/warehouses')).data,
    staleTime: 60_000,
    enabled: all,
  });
  const own = context.data?.storeWarehouses;
  const locations = useMemo(
    () => (all ? warehouses.data && stockLocations(warehouses.data) : own),
    [all, own, warehouses.data],
  );
  const names = useMemo(
    () =>
      new Map(
        (warehouses.data ?? []).map((one) => [
          one.id,
          one.kind === 'TRANSIT' ? t('inventory.binTypes.TRANSIT') : one.name,
        ]),
      ),
    [warehouses.data, t],
  );
  return {
    all,
    /** Undefined until the server told them. */
    locations,
    names,
    today: context.data?.today ?? null,
    error: context.error ?? (all ? warehouses.error : null),
    refetch: () => {
      void context.refetch();
      if (all) void warehouses.refetch();
    },
  };
}

/**
 * The location's products (or every location's, with `ALL_LOCATIONS`) page by page, in the catalog's order: those holding stock, or with `q`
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
            ...(warehouseId === ALL_LOCATIONS ? {} : { warehouseId: warehouseId ?? 0 }),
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
  /** Left out: every location's movements. */
  warehouseId?: number;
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
              ...query,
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
