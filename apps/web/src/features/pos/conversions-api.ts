import { type components, idempotencyKey } from '@tugeel/api-client';
import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { useApiClient } from '@/app/api-client-context';
import { unwrap } from '@/lib/problem';

// The supermarket's conversions (ADR-0309): the hall's orders to the warehouse and what their goods
// were turned into. Every write refreshes `['pos-conversions']`.

export type Conversion = components['schemas']['PosConversion'];
export type ConversionDetail = components['schemas']['PosConversionDetail'];
export type ConversionInput = components['schemas']['PosConversionInput'];
export type ConversionGroup = components['schemas']['PosConversionGroup'];
export type ConversionSettings = components['schemas']['PosConversionSettings'];
export type ConversionStatus = Conversion['status'];
export type ConversionGroupsRequest = components['schemas']['PosConversionGroupsRequest'];
export type ConversionCreateRequest = components['schemas']['PosConversionCreateRequest'];

const KEY = ['pos-conversions'] as const;

export function useConversionSettings() {
  const api = useApiClient();
  return useQuery({
    queryKey: [...KEY, 'settings'],
    queryFn: async ({ signal }) =>
      unwrap(await api.GET('/api/v1/pos/conversions/settings', { signal })),
    staleTime: 60_000,
  });
}

export function useConversions(filter: { status?: ConversionStatus }) {
  const api = useApiClient();
  return useInfiniteQuery({
    queryKey: [...KEY, 'list', filter],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) =>
      unwrap(
        await api.GET('/api/v1/pos/conversions', {
          params: { query: { ...filter, cursor: pageParam, limit: 30 } },
          signal,
        }),
      ),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
  });
}

export function useConversion(id: number | null) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...KEY, 'detail', id],
    enabled: id !== null,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/pos/conversions/{id}', {
          params: { path: { id: id ?? 0 } },
          signal,
        }),
      ),
  });
}

export function useConversionMutations() {
  const api = useApiClient();
  const queryClient = useQueryClient();
  const done = () => queryClient.invalidateQueries({ queryKey: KEY });
  return {
    /** `key`: one per attempt the person makes (a retry of the same send reuses it). */
    create: useMutation({
      mutationFn: async ({ key, body }: { key: string; body: ConversionCreateRequest }) =>
        unwrap(
          await api.POST('/api/v1/pos/conversions', {
            params: { header: idempotencyKey(key) },
            body,
          }),
        ),
      onSuccess: done,
    }),
    saveGroups: useMutation({
      mutationFn: async ({ id, body }: { id: number; body: ConversionGroupsRequest }) =>
        unwrap(
          await api.PUT('/api/v1/pos/conversions/{id}/groups', {
            params: { path: { id } },
            body,
          }),
        ),
      onSuccess: done,
    }),
    step: useMutation({
      mutationFn: async ({
        id,
        step,
        key,
      }: {
        id: number;
        step: 'post' | 'cancel';
        key: string;
      }) => {
        const params = { params: { path: { id }, header: idempotencyKey(key) } };
        return step === 'post'
          ? unwrap(await api.POST('/api/v1/pos/conversions/{id}/post', params))
          : unwrap(await api.POST('/api/v1/pos/conversions/{id}/cancel', params));
      },
      onSuccess: done,
    }),
    /** «Одоо шалгах» (ADR-0330): the halls' automatic orders now; `key` per press. */
    runHallMin: useMutation({
      mutationFn: async (key: string) =>
        unwrap(
          await api.POST('/api/v1/pos/conversions/settings/hall-min/run', {
            params: { header: idempotencyKey(key) },
          }),
        ),
      onSuccess: done,
    }),
    setLocation: useMutation({
      mutationFn: async ({
        warehouseId,
        body,
      }: {
        warehouseId: number;
        body: components['schemas']['PosConversionLocationRequest'];
      }) =>
        unwrap(
          await api.PUT('/api/v1/pos/conversions/settings/{warehouseId}', {
            params: { path: { warehouseId } },
            body,
          }),
        ),
      onSuccess: done,
    }),
  };
}
