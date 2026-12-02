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
import { uploadFile } from '@/lib/upload';

type Schemas = components['schemas'];
export type FacebookConversation = Schemas['FacebookConversation'];
export type FacebookMessage = Schemas['FacebookMessage'];
export type FacebookSettings = Schemas['FacebookSettings'];
export type FacebookSettingsRequest = Schemas['FacebookSettingsUpdateRequest'];
export type FacebookPost = Schemas['FacebookPost'];
export type FacebookPagePost = Schemas['FacebookPagePost'];
export type FacebookComment = Schemas['FacebookComment'];

const ROOT = ['facebook'] as const;
export const FACEBOOK_KEYS = {
  lists: [...ROOT, 'conversations'] as const,
  list: (unread: boolean) => [...ROOT, 'conversations', unread] as const,
  one: (id: number) => [...ROOT, 'conversation', id] as const,
  picture: (id: number) => [...ROOT, 'picture', id] as const,
  messages: (id: number) => [...ROOT, 'messages', id] as const,
  unread: [...ROOT, 'unread'] as const,
  settings: [...ROOT, 'settings'] as const,
  posts: (imageId: number) => [...ROOT, 'posts', imageId] as const,
  pagePosts: [...ROOT, 'page-posts'] as const,
  comments: (postId: string) => [...ROOT, 'comments', postId] as const,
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

/** The person's profile picture as a data URL, or null when Meta does not show it. */
export function useFacebookPicture(id: number) {
  const api = useApiClient();
  return useQuery({
    queryKey: FACEBOOK_KEYS.picture(id),
    queryFn: async ({ signal }) => {
      const { data } = await api.GET('/api/v1/facebook/conversations/{id}/picture', {
        params: { path: { id } },
        parseAs: 'blob',
        signal,
      });
      if (!(data instanceof Blob) || data.size === 0) return null;
      return await new Promise<string | null>((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : null);
        reader.onerror = () => resolve(null);
        reader.readAsDataURL(data);
      });
    },
    staleTime: 60 * 60 * 1000,
    gcTime: 6 * 60 * 60 * 1000,
    retry: false,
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
    /** A file uploaded first (kind facebook.attachment), then sent; one key per picked file. */
    sendFile: useMutation({
      mutationFn: async (input: { id: number; file: File; key: string }) => {
        const fileId = await uploadFile(api, 'facebook.attachment', input.file);
        return unwrap(
          await api.POST('/api/v1/facebook/conversations/{id}/files', {
            params: { path: { id: input.id }, header: idempotencyKey(input.key) },
            body: { fileId, name: input.file.name },
          }),
        );
      },
      onSuccess: (_message, input) => {
        void queryClient.invalidateQueries({ queryKey: FACEBOOK_KEYS.messages(input.id) });
        refresh(input.id);
      },
    }),
    /** The model drafts an answer; nothing is sent. */
    draft: useMutation({
      mutationFn: async (id: number) =>
        unwrap(
          await api.POST('/api/v1/facebook/conversations/{id}/draft', {
            params: { path: { id } },
          }),
        ),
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

export function useFacebookSettings(enabled = true) {
  const api = useApiClient();
  return useQuery({
    queryKey: FACEBOOK_KEYS.settings,
    enabled,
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

/** A post's text drafted by the model from the picture; the person edits it before publishing. */
export function useFacebookCaption() {
  const api = useApiClient();
  return useMutation({
    mutationFn: async (input: { imageId: number; note: string }) =>
      unwrap(
        await api.POST('/api/v1/facebook/posts/caption', {
          body: { imageId: input.imageId, note: input.note.trim() || null },
        }),
      ),
  });
}

/** The Page's latest posts as Meta reports them now. */
export function useFacebookPagePosts() {
  const api = useApiClient();
  return useInfiniteQuery({
    queryKey: FACEBOOK_KEYS.pagePosts,
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) =>
      unwrap(
        await api.GET('/api/v1/facebook/page-posts', {
          params: { query: { after: pageParam } },
          signal,
        }),
      ),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
  });
}

export function useFacebookComments(postId: string | null) {
  const api = useApiClient();
  return useQuery({
    queryKey: FACEBOOK_KEYS.comments(postId ?? ''),
    enabled: postId !== null,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/facebook/page-posts/{postId}/comments', {
          params: { path: { postId: postId ?? '' } },
          signal,
        }),
      ),
    refetchInterval: POLL_MS * 3,
  });
}

export function useFacebookComment() {
  const api = useApiClient();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      postId: string;
      parentId: string | null;
      message: string;
      key: string;
    }) =>
      unwrap(
        await api.POST('/api/v1/facebook/page-posts/{postId}/comments', {
          params: { path: { postId: input.postId }, header: idempotencyKey(input.key) },
          body: { message: input.message, parentId: input.parentId },
        }),
      ),
    onSuccess: (_created, input) => {
      void queryClient.invalidateQueries({ queryKey: FACEBOOK_KEYS.comments(input.postId) });
      void queryClient.invalidateQueries({ queryKey: FACEBOOK_KEYS.pagePosts });
    },
  });
}
