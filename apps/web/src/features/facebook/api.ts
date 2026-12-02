import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { type components, idempotencyKey } from '@tugeel/api-client';
import { useApiClient } from '@/app/api-client-context';
import { unwrap } from '@/lib/problem';

type Schemas = components['schemas'];
export type FacebookConversation = Schemas['FacebookConversation'];
export type FacebookMessage = Schemas['FacebookMessage'];
export type FacebookSettings = Schemas['FacebookSettings'];
export type FacebookSettingsRequest = Schemas['FacebookSettingsUpdateRequest'];
export type FacebookPost = Schemas['FacebookPost'];

const ROOT = ['facebook'] as const;
export const FACEBOOK_KEYS = {
  lists: [...ROOT, 'conversations'] as const,
  list: (unread: boolean) => [...ROOT, 'conversations', unread] as const,
  one: (id: number) => [...ROOT, 'conversation', id] as const,
  messages: (id: number) => [...ROOT, 'messages', id] as const,
  unread: [...ROOT, 'unread'] as const,
  settings: [...ROOT, 'settings'] as const,
  posts: (imageId: number) => [...ROOT, 'posts', imageId] as const,
};

/** How often an open page asks for new messages: Meta's webhook writes them as they come. */
const POLL_MS = 10_000;

export function useFacebookConversations(unread: boolean) {
  const api = useApiClient();
  return useInfiniteQuery({
    queryKey: FACEBOOK_KEYS.list(unread),
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) =>
      unwrap(
        await api.GET('/api/v1/facebook/conversations', {
          params: { query: { cursor: pageParam, limit: 30, unread } },
          signal,
        }),
      ),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
    refetchInterval: POLL_MS,
  });
}

export function useFacebookUnread(enabled = true) {
  const api = useApiClient();
  return useQuery({
    queryKey: FACEBOOK_KEYS.unread,
    enabled,
    queryFn: async ({ signal }) => unwrap(await api.GET('/api/v1/facebook/unread', { signal })),
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
  });
}

export function useFacebookConversation(id: number | null) {
  const api = useApiClient();
  return useQuery({
    queryKey: FACEBOOK_KEYS.one(id ?? 0),
    enabled: id !== null,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/facebook/conversations/{id}', {
          params: { path: { id: id ?? 0 } },
          signal,
        }),
      ),
    refetchInterval: POLL_MS,
    retry: false,
  });
}

/** The newest 50 messages, oldest first; the page asks again every few seconds. */
export function useFacebookMessages(id: number | null) {
  const api = useApiClient();
  return useQuery({
    queryKey: FACEBOOK_KEYS.messages(id ?? 0),
    enabled: id !== null,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/facebook/conversations/{id}/messages', {
          params: { path: { id: id ?? 0 }, query: {} },
          signal,
        }),
      ),
    refetchInterval: POLL_MS,
    retry: false,
  });
}

export function useFacebookMutations() {
  const api = useApiClient();
  const queryClient = useQueryClient();
  const refresh = (id: number) => {
    void queryClient.invalidateQueries({ queryKey: FACEBOOK_KEYS.lists });
    void queryClient.invalidateQueries({ queryKey: FACEBOOK_KEYS.unread });
    void queryClient.invalidateQueries({ queryKey: FACEBOOK_KEYS.one(id) });
  };
  return {
    /** One key per typed message, resent unchanged when the send failed (ADR-0004). */
    reply: useMutation({
      mutationFn: async (input: { id: number; text: string; key: string }) =>
        unwrap(
          await api.POST('/api/v1/facebook/conversations/{id}/messages', {
            params: { path: { id: input.id }, header: idempotencyKey(input.key) },
            body: { text: input.text },
          }),
        ),
      onSuccess: (_message, input) => {
        void queryClient.invalidateQueries({ queryKey: FACEBOOK_KEYS.messages(input.id) });
        refresh(input.id);
      },
    }),
    read: useMutation({
      mutationFn: async (id: number) => {
        const result = await api.POST('/api/v1/facebook/conversations/{id}/read', {
          params: { path: { id } },
        });
        unwrap(result);
        return id;
      },
      onSuccess: refresh,
    }),
  };
}

export function useFacebookSettings() {
  const api = useApiClient();
  return useQuery({
    queryKey: FACEBOOK_KEYS.settings,
    queryFn: async ({ signal }) => unwrap(await api.GET('/api/v1/facebook/settings', { signal })),
  });
}

export function useUpdateFacebookSettings() {
  const api = useApiClient();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (body: FacebookSettingsRequest) =>
      unwrap(await api.PATCH('/api/v1/facebook/settings', { body })),
    onSuccess: (settings) => queryClient.setQueryData(FACEBOOK_KEYS.settings, settings),
  });
}

export function useFacebookPosts(imageId: number, enabled: boolean) {
  const api = useApiClient();
  return useQuery({
    queryKey: FACEBOOK_KEYS.posts(imageId),
    enabled,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/facebook/posts/image/{imageId}', {
          params: { path: { imageId } },
          signal,
        }),
      ),
  });
}

export function usePublishToFacebook() {
  const api = useApiClient();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: { imageId: number; caption: string; key: string }) =>
      unwrap(
        await api.POST('/api/v1/facebook/posts', {
          params: { header: idempotencyKey(input.key) },
          body: { imageId: input.imageId, caption: input.caption.trim() || null },
        }),
      ),
    onSettled: (_post, _error, input) =>
      void queryClient.invalidateQueries({ queryKey: FACEBOOK_KEYS.posts(input.imageId) }),
  });
}
