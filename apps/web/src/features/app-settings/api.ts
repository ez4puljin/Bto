import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type components, idempotencyKey } from '@tugeel/api-client';
import { useApiClient } from '@/app/api-client-context';
import { KEYS as SEGMENT_KEYS } from '@/features/segments/api';
import { unwrap } from '@/lib/problem';

type Schemas = components['schemas'];
export type AppSettings = Schemas['AppSettings'];
export type AppSettingsRequest = Schemas['AppSettingsRequest'];
export type AppHomeSections = Schemas['AppHomeSections'];
export type AppStockWarehouses = Schemas['AppStockWarehouses'];
export type StaffAssortment = Schemas['StaffAppAssortment'];
export type StaffAssortmentRequest = Schemas['StaffAppAssortmentRequest'];

/** The home's sections in the order the app shows them (the fixed order, ADR-0092 #2). */
export const HOME_SECTIONS = [
  'PROMOTIONS',
  'DISCOUNTS',
  'NEW',
] as const satisfies readonly (keyof AppHomeSections)[];

export const APP_SETTINGS_KEY = ['app-settings'] as const;

/** The two apps' settings (ADR-0127): one row, read by the home's keepers and the settings' readers. */
export function useAppSettings() {
  const api = useApiClient();
  return useQuery({
    queryKey: APP_SETTINGS_KEY,
    queryFn: async ({ signal }) => unwrap(await api.GET('/api/v1/app-settings', { signal })),
  });
}

/**
 * The row's request part: what PUT takes back (every save sends the whole row). The stock settings
 * (ADR-0173) are left out: the server keeps them when they are absent, so a page that did not
 * change them never sends back a copy it read earlier; only the stock card adds them.
 */
export function requestOf(settings: AppSettings): AppSettingsRequest {
  return {
    assortmentSegmentId: settings.assortmentSegmentId,
    homeSections: settings.homeSections,
    minOrderAmount: settings.minOrderAmount,
    appName: settings.appName,
    appColor: settings.appColor,
  };
}

/**
 * Saves the whole row; the answer replaces the cached settings. The assortment changes what the
 * segments page shows beside a segment, so the segments are refreshed too.
 */
export function useSaveAppSettings() {
  const api = useApiClient();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (body: AppSettingsRequest) =>
      unwrap(await api.PUT('/api/v1/app-settings', { body })),
    onSuccess: (saved) => {
      queryClient.setQueryData(APP_SETTINGS_KEY, saved);
      void queryClient.invalidateQueries({ queryKey: SEGMENT_KEYS.segments });
    },
  });
}

const STAFF_ASSORTMENTS_KEY = ['app-settings', 'staff-assortments'] as const;

/** Which products the staff app shows whom (ADR-0164). */
export function useStaffAssortments() {
  const api = useApiClient();
  return useQuery({
    queryKey: STAFF_ASSORTMENTS_KEY,
    queryFn: async ({ signal }) =>
      unwrap(await api.GET('/api/v1/app-settings/staff-assortments', { signal })),
    select: (page) => page.data,
  });
}

export function useStaffAssortmentMutations() {
  const api = useApiClient();
  const queryClient = useQueryClient();
  const changed = () => void queryClient.invalidateQueries({ queryKey: STAFF_ASSORTMENTS_KEY });
  return {
    create: useMutation({
      mutationFn: async ({ key, body }: { key: string; body: StaffAssortmentRequest }) =>
        unwrap(
          await api.POST('/api/v1/app-settings/staff-assortments', {
            params: { header: idempotencyKey(key) },
            body,
          }),
        ),
      onSuccess: changed,
    }),
    update: useMutation({
      mutationFn: async ({ id, body }: { id: number; body: StaffAssortmentRequest }) =>
        unwrap(
          await api.PUT('/api/v1/app-settings/staff-assortments/{id}', {
            params: { path: { id } },
            body,
          }),
        ),
      onSuccess: changed,
    }),
    remove: useMutation({
      mutationFn: async (id: number) =>
        unwrap(
          await api.DELETE('/api/v1/app-settings/staff-assortments/{id}', {
            params: { path: { id } },
          }),
        ),
      onSuccess: changed,
    }),
  };
}

export type StaffAppMenuPerson = Schemas['StaffAppMenuPerson'];

const STAFF_APP_MENUS_KEY = ['app-settings', 'staff-menus'] as const;

/** Every active staff member's staff-app menus, by position and on their own (ADR-0278). */
export function useStaffAppMenus() {
  const api = useApiClient();
  return useQuery({
    queryKey: STAFF_APP_MENUS_KEY,
    queryFn: async ({ signal }) => unwrap(await api.GET('/api/v1/staff-app-menus', { signal })),
    select: (page) => page.data,
  });
}

/** Replaces one person's own menu rights; the answer replaces their row. */
export function useSaveStaffAppMenus() {
  const api = useApiClient();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      userId: number;
      permissions: StaffAppMenuPerson['extraPermissions'];
    }) =>
      unwrap(
        await api.PUT('/api/v1/staff-app-menus/{userId}', {
          params: { path: { userId: input.userId } },
          body: { permissions: input.permissions },
        }),
      ),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: STAFF_APP_MENUS_KEY }),
  });
}
