import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type components, idempotencyKey } from '@tugeel/api-client';
import { useSignedIn } from '../state/session';
import { unwrap } from './problem';

// «Хөрвүүлэлт» (ADR-0309) on the phone: the hall's orders to the warehouse and what their goods
// were turned into, on the routes the office's page uses. Every write reads the lists again.

type Schemas = components['schemas'];
export type Conversion = Schemas['PosConversion'];
export type ConversionDetail = Schemas['PosConversionDetail'];
export type ConversionInput = Schemas['PosConversionInput'];
export type ConversionStatus = Conversion['status'];

const KEY = ['pos', 'conversions'] as const;

/** The halls that have their settings, with where an order of each lands. */
export function useConversionSettings() {
  const { session } = useSignedIn();
  return useQuery({
    queryKey: [...KEY, 'settings'] as const,
    queryFn: async () => unwrap(await session.client.GET('/api/v1/pos/conversions/settings')),
    staleTime: 60_000,
  });
}

/** The newest fifty of a state (`null`: every state). */
export function useConversions(status: ConversionStatus | null) {
  const { session } = useSignedIn();
  return useQuery({
    queryKey: [...KEY, 'list', status] as const,
    queryFn: async () =>
      unwrap(
        await session.client.GET('/api/v1/pos/conversions', {
          params: { query: { ...(status ? { status } : {}), limit: 50 } },
        }),
      ),
    placeholderData: keepPreviousData,
  });
}

export function useConversion(id: number | null) {
  const { session } = useSignedIn();
  return useQuery({
    queryKey: [...KEY, 'detail', id] as const,
    enabled: id !== null,
    queryFn: async () =>
      unwrap(
        await session.client.GET('/api/v1/pos/conversions/{id}', {
          params: { path: { id: id ?? 0 } },
        }),
      ),
  });
}

/** Products by name, code or barcode: a good to order, or what a conversion makes. */
export function useConversionProducts(q: string) {
  const { session } = useSignedIn();
  return useQuery({
    queryKey: [...KEY, 'products', q] as const,
    queryFn: async () =>
      unwrap(
        await session.client.GET('/api/v1/products/lookup', {
          params: { query: { q, limit: 20 } },
        }),
      ),
    enabled: q.length >= 2,
    placeholderData: keepPreviousData,
  });
}

export function useConversionWrites() {
  const { session } = useSignedIn();
  const queryClient = useQueryClient();
  const done = () => void queryClient.invalidateQueries({ queryKey: KEY });
  /** `key`: one per send the person makes; a retry after a lost answer reuses it. */
  const create = useMutation({
    mutationFn: async ({
      key,
      body,
    }: {
      key: string;
      body: Schemas['PosConversionCreateRequest'];
    }) =>
      unwrap(
        await session.client.POST('/api/v1/pos/conversions', {
          params: { header: idempotencyKey(key) },
          body,
        }),
      ),
    onSuccess: done,
  });
  const saveGroups = useMutation({
    mutationFn: async ({ id, body }: { id: number; body: Schemas['PosConversionGroupsRequest'] }) =>
      unwrap(
        await session.client.PUT('/api/v1/pos/conversions/{id}/groups', {
          params: { path: { id } },
          body,
        }),
      ),
    onSuccess: done,
  });
  const step = useMutation({
    mutationFn: async ({ id, step, key }: { id: number; step: 'post' | 'cancel'; key: string }) => {
      const params = { params: { path: { id }, header: idempotencyKey(key) } };
      return step === 'post'
        ? unwrap(await session.client.POST('/api/v1/pos/conversions/{id}/post', params))
        : unwrap(await session.client.POST('/api/v1/pos/conversions/{id}/cancel', params));
    },
    onSuccess: done,
  });
  return { create, saveGroups, step };
}
