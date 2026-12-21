import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { components } from '@tugeel/api-client';
import { useApiClient } from '@/app/api-client-context';
import { unwrap } from '@/lib/problem';

// «Хаалганы цоож» (ADR-0381): the doors, their tokens and every attempt to open one.

type Schemas = components['schemas'];
export type DoorDevice = Schemas['DoorDevice'];
export type DoorDeviceWithToken = Schemas['DoorDeviceWithToken'];
export type DoorLogEntry = Schemas['DoorLogEntry'];
export type DoorDeviceInput = Schemas['DoorDeviceInputDto'];

const KEY = ['door-locks'] as const;

export function useDoorDevices() {
  const api = useApiClient();
  return useQuery({
    queryKey: [...KEY, 'devices'],
    queryFn: async ({ signal }) => unwrap(await api.GET('/api/v1/door-locks', { signal })),
  });
}

export function useDoorLog(deviceId: number | undefined, ok: boolean | undefined) {
  const api = useApiClient();
  return useInfiniteQuery({
    queryKey: [...KEY, 'log', deviceId ?? null, ok ?? null],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) =>
      unwrap(
        await api.GET('/api/v1/door-locks/log', {
          params: { query: { deviceId, ok, cursor: pageParam } },
          signal,
        }),
      ),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    refetchInterval: 15_000,
    refetchOnWindowFocus: true,
  });
}

export function useDoorMutations() {
  const api = useApiClient();
  const queryClient = useQueryClient();
  const refresh = () => void queryClient.invalidateQueries({ queryKey: KEY });
  return {
    create: useMutation({
      mutationFn: async (body: DoorDeviceInput) =>
        unwrap(await api.POST('/api/v1/door-locks', { body })),
      onSuccess: refresh,
    }),
    update: useMutation({
      mutationFn: async (input: { id: number; body: DoorDeviceInput }) =>
        unwrap(
          await api.PATCH('/api/v1/door-locks/{id}', {
            params: { path: { id: input.id } },
            body: input.body,
          }),
        ),
      onSuccess: refresh,
    }),
    renew: useMutation({
      mutationFn: async (id: number) =>
        unwrap(await api.POST('/api/v1/door-locks/{id}/token', { params: { path: { id } } })),
      onSuccess: refresh,
    }),
  };
}
