import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { components } from '@tugeel/api-client';
import { useCallback } from 'react';
import { useApiClient } from '@/app/api-client-context';
import { unwrap } from '@/lib/problem';

type Schemas = components['schemas'];
export type MarketingSkill = Schemas['MarketingSkill'];
export type MarketingSkillField = Schemas['MarketingSkillField'];
export type AdImage = Schemas['AdImage'];
export type ImageSettings = Schemas['MarketingImageSettings'];
export type ImageSettingsUpdate = Schemas['MarketingImageSettingsUpdateRequest'];
export type ImageCheck = Schemas['MarketingImageSettingsTestResult'];
export type MarketingUsage = Schemas['MarketingUsage'];
export type MarketingUsageTotals = Schemas['MarketingUsageTotals'];
export type GalleryItem = Schemas['MarketingGalleryItem'];
export type ProductFacts = Schemas['MarketingProductFacts'];

const KEYS = {
  skills: ['marketing', 'skills'] as const,
  status: ['marketing', 'status'] as const,
  settings: ['marketing', 'settings'] as const,
  image: (id: string) => ['marketing', 'image', id] as const,
  usage: (days: number) => ['marketing', 'usage', days] as const,
  gallery: ['marketing', 'gallery'] as const,
  thumb: (id: number) => ['marketing', 'gallery', 'thumb', id] as const,
};

/** How often a picture being made is asked about. */
const POLL_MS = 3_000;

/** The skills of the server's `skills/*.md` (ADR-0261). */
export function useMarketingSkills() {
  const api = useApiClient();
  return useQuery({
    queryKey: KEYS.skills,
    queryFn: async ({ signal }) => unwrap(await api.GET('/api/v1/marketing/skills', { signal })),
    staleTime: 5 * 60_000,
  });
}

export function useMarketingStatus() {
  const api = useApiClient();
  return useQuery({
    queryKey: KEYS.status,
    queryFn: async ({ signal }) => unwrap(await api.GET('/api/v1/marketing/status', { signal })),
  });
}

/** Starts a picture; the server answers at once with its id. */
export function useStartAdImage() {
  const api = useApiClient();
  return useMutation({
    mutationFn: async (body: Schemas['AdImageRequest']) =>
      unwrap(await api.POST('/api/v1/marketing/images', { body })),
  });
}

/** A picture, asked about every few seconds until it is done or failed. */
export function useAdImage(id: string) {
  const api = useApiClient();
  return useQuery({
    queryKey: KEYS.image(id),
    queryFn: async ({ signal }) =>
      unwrap(await api.GET('/api/v1/marketing/images/{id}', { params: { path: { id } }, signal })),
    refetchInterval: (query) =>
      query.state.data?.status === 'DONE' || query.state.data?.status === 'FAILED'
        ? false
        : POLL_MS,
    staleTime: Infinity,
    retry: 1,
  });
}

/** A product's name, prices and discount for the skill fields that fill from it (ADR-0265). */
export function useFetchProductFacts() {
  const api = useApiClient();
  return useCallback(
    async (id: number) =>
      unwrap(await api.GET('/api/v1/marketing/products/{id}/facts', { params: { path: { id } } })),
    [api],
  );
}

/** «Хадгалсан зургууд» (ADR-0264): the company's kept pictures, newest first. */
export function useGallery(mine: boolean) {
  const api = useApiClient();
  return useInfiniteQuery({
    queryKey: [...KEYS.gallery, mine ? 'mine' : 'all'],
    initialPageParam: undefined as number | undefined,
    queryFn: async ({ pageParam, signal }) =>
      unwrap(
        await api.GET('/api/v1/marketing/gallery', {
          params: { query: { ...(pageParam ? { cursor: pageParam } : {}), mine } },
          signal,
        }),
      ),
    getNextPageParam: (page) =>
      page.nextCursor ? Number.parseInt(page.nextCursor, 10) : undefined,
  });
}

/** A kept picture's bytes: its JPEG thumbnail, or the PNG itself. */
export function useGalleryPicture(id: number, thumb: boolean) {
  const api = useApiClient();
  return useQuery({
    queryKey: thumb ? KEYS.thumb(id) : [...KEYS.gallery, 'full', id],
    queryFn: async ({ signal }): Promise<Blob> =>
      unwrap(
        await api.GET('/api/v1/marketing/gallery/{id}/picture', {
          params: { path: { id }, query: { thumb } },
          parseAs: 'blob',
          signal,
        }),
      ),
    staleTime: Infinity,
  });
}

/** The PNG of a kept picture, fetched when a button needs it. */
export function useFetchGalleryPicture() {
  const api = useApiClient();
  const queryClient = useQueryClient();
  return (id: number): Promise<Blob> =>
    queryClient.fetchQuery({
      queryKey: [...KEYS.gallery, 'full', id],
      queryFn: async ({ signal }): Promise<Blob> =>
        unwrap(
          await api.GET('/api/v1/marketing/gallery/{id}/picture', {
            params: { path: { id }, query: { thumb: false } },
            parseAs: 'blob',
            signal,
          }),
        ),
      staleTime: Infinity,
    });
}

export function useRemoveFromGallery() {
  const api = useApiClient();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (id: number) =>
      unwrap(await api.DELETE('/api/v1/marketing/gallery/{id}', { params: { path: { id } } })),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: KEYS.gallery }),
  });
}

/** A picture just made is in the gallery now: its list is read again. */
export function useRefreshGallery() {
  const queryClient = useQueryClient();
  return useCallback(
    () => queryClient.invalidateQueries({ queryKey: KEYS.gallery }),
    [queryClient],
  );
}

/** Who made how many pictures and at what estimated cost (ADR-0262). */
export function useMarketingUsage(days: 7 | 30 | 90) {
  const api = useApiClient();
  return useQuery({
    queryKey: KEYS.usage(days),
    queryFn: async ({ signal }) =>
      unwrap(await api.GET('/api/v1/marketing/usage', { params: { query: { days } }, signal })),
    refetchInterval: 60_000,
  });
}

/** The image service's key (never returned), model and quality. */
export function useImageSettings() {
  const api = useApiClient();
  return useQuery({
    queryKey: KEYS.settings,
    queryFn: async ({ signal }) => unwrap(await api.GET('/api/v1/marketing/settings', { signal })),
  });
}

export function useImageSettingsMutations() {
  const api = useApiClient();
  const queryClient = useQueryClient();
  const refresh = () =>
    Promise.all(
      [KEYS.settings, KEYS.status].map((queryKey) => queryClient.invalidateQueries({ queryKey })),
    );
  return {
    update: useMutation({
      mutationFn: async (body: ImageSettingsUpdate) =>
        unwrap(await api.PATCH('/api/v1/marketing/settings', { body })),
      onSuccess: refresh,
    }),
    test: useMutation({
      mutationFn: async (body: { apiKey?: string; model?: string }) =>
        unwrap(await api.POST('/api/v1/marketing/settings/test', { body })),
    }),
  };
}

/** Which sentence tells why a picture failed. */
export function adImageFailureOf(
  image: AdImage,
): 'failedKey' | 'failedBlocked' | 'failedTimeout' | 'failedVerify' | 'failed' {
  const failure = image.failure;
  if (!failure) return 'failed';
  if (failure.reason === 'TIMEOUT') return 'failedTimeout';
  if (
    failure.status === 401 ||
    failure.status === 429 ||
    failure.providerCode === 'insufficient_quota' ||
    failure.providerCode === 'invalid_api_key'
  )
    return 'failedKey';
  // OpenAI answers 403 until the organisation is verified for gpt-image-1
  if (failure.status === 403) return 'failedVerify';
  if (
    failure.providerCode === 'moderation_blocked' ||
    failure.providerCode === 'content_policy_violation'
  )
    return 'failedBlocked';
  return 'failed';
}

/** The provider's own code of a failure, shown beside the text so the cause can be looked up. */
export function adImageFailureCodeOf(image: AdImage): string | null {
  const failure = image.failure;
  if (!failure) return null;
  const parts = [failure.status === null ? null : String(failure.status), failure.providerCode];
  const code = parts.filter((part): part is string => Boolean(part)).join(' · ');
  return code || failure.reason;
}

/** The picture's bytes as a file to save or show. */
export function pngBlobOf(base64: string): Blob {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return new Blob([bytes], { type: 'image/png' });
}
