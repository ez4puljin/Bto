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
export type PhoneLine = Schemas['PhoneLine'];
export type PhoneLineCreated = Schemas['PhoneLineCreated'];
export type PhoneSchedule = Schemas['PhoneSchedule'];
export type PhoneCall = Schemas['PhoneCall'];
export type PhoneCallMessage = Schemas['PhoneCallMessage'];
export type PhoneCallOutcome = NonNullable<PhoneCall['outcome']>;
export type PhoneNoHitSearch = Schemas['PhoneNoHitSearch'];
export type PhoneAlias = Schemas['PhoneAlias'];
export type PhoneAliasStatus = PhoneAlias['status'];
export type PhoneLesson = Schemas['PhoneLesson'];

const KEYS = {
  lines: ['phone-agent', 'lines'] as const,
  calls: ['phone-agent', 'calls'] as const,
  noHits: ['phone-agent', 'no-hits'] as const,
  aliases: ['phone-agent', 'aliases'] as const,
  lessons: ['phone-agent', 'lessons'] as const,
};

/** The phone lines, asked again every half minute for their «online». */
export function usePhoneLines() {
  const api = useApiClient();
  return useQuery({
    queryKey: KEYS.lines,
    queryFn: async ({ signal }) => unwrap(await api.GET('/api/v1/phone-lines', { signal })),
    refetchInterval: 30_000,
  });
}

/**
 * The install line of the call bridge on the server itself (`tools/call-bridge/linux/install.sh`,
 * the owner 2026-12-04: the line's phone beside the server, no PC): pasted into the server's
 * terminal as its own user. The phone is then paired to the server's Bluetooth.
 */
export function callBridgeServerLine(key: string): string {
  return `bash ~/bto/tools/call-bridge/linux/install.sh --key '${key}'`;
}

/**
 * The install line of the Windows call bridge (`tools/call-bridge/windows/install.ps1`, ADR-0232):
 * pasted into an ordinary PowerShell window (not administrator) on the PC beside the phone.
 */
export function callBridgeInstallLine(server: string, key: string): string {
  return `[Net.ServicePointManager]::SecurityProtocol='Tls12'; & ([scriptblock]::Create((irm https://raw.githubusercontent.com/ez4puljin/Bto/main/tools/call-bridge/windows/install.ps1))) -Server '${server}' -Key '${key}'`;
}

export function usePhoneLineMutations() {
  const api = useApiClient();
  const queryClient = useQueryClient();
  const changed = () => queryClient.invalidateQueries({ queryKey: KEYS.lines });
  return {
    create: useMutation({
      mutationFn: async ({
        key,
        ...body
      }: { key: string } & Schemas['PhoneLineCreateRequestDto']) =>
        unwrap(
          await api.POST('/api/v1/phone-lines', {
            params: { header: idempotencyKey(key) },
            body,
          }),
        ),
      onSuccess: changed,
    }),
    update: useMutation({
      mutationFn: async ({ id, ...body }: { id: number } & Schemas['PhoneLineUpdateRequestDto']) =>
        unwrap(await api.PUT('/api/v1/phone-lines/{id}', { params: { path: { id } }, body })),
      onSuccess: changed,
    }),
    newKey: useMutation({
      mutationFn: async (id: number) =>
        unwrap(
          await api.POST('/api/v1/phone-lines/{id}/key', {
            params: { path: { id }, header: idempotencyKey(crypto.randomUUID()) },
          }),
        ),
      onSuccess: changed,
    }),
  };
}

/** Newest first; the api filters by outcome, Ulaanbaatar days (from, to) and whether an order was placed. */
export function usePhoneCalls(filters: {
  outcome?: PhoneCallOutcome | undefined;
  from?: string | undefined;
  to?: string | undefined;
  hasOrder?: boolean | undefined;
}) {
  const api = useApiClient();
  return useInfiniteQuery({
    queryKey: [...KEYS.calls, 'list', filters],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) =>
      unwrap(
        await api.GET('/api/v1/phone-calls', {
          params: {
            query: {
              cursor: pageParam,
              limit: 50,
              outcome: filters.outcome,
              from: filters.from,
              to: filters.to,
              hasOrder: filters.hasOrder ? 'true' : undefined,
            },
          },
          signal,
        }),
      ),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
  });
}

export function usePhoneCall(id: number) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...KEYS.calls, 'one', id],
    queryFn: async ({ signal }) =>
      unwrap(await api.GET('/api/v1/phone-calls/{id}', { params: { path: { id } }, signal })),
  });
}

export function usePhoneNoHits() {
  const api = useApiClient();
  return useInfiniteQuery({
    queryKey: KEYS.noHits,
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) =>
      unwrap(
        await api.GET('/api/v1/phone-searches/no-hits', {
          params: { query: { cursor: pageParam, limit: 50 } },
          signal,
        }),
      ),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
  });
}

/** The callback task a call left, if any: the api lists one status at a time, so all three are asked. */
export function usePhoneCallbackOf(callId: number, enabled: boolean) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...KEYS.calls, 'callback', callId],
    enabled,
    queryFn: async ({ signal }) => {
      const pages = await Promise.all(
        (['OPEN', 'DONE', 'DROPPED'] as const).map(async (status) =>
          unwrap(
            await api.GET('/api/v1/phone-callbacks', {
              params: { query: { status, limit: 100 } },
              signal,
            }),
          ),
        ),
      );
      return pages.flatMap((page) => page.data).find((item) => item.callId === callId) ?? null;
    },
  });
}

/** The words callers use for products (ADR-0283), one status at a time, newest first. */
export function usePhoneAliases(status: PhoneAliasStatus) {
  const api = useApiClient();
  return useInfiniteQuery({
    queryKey: [...KEYS.aliases, status],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) =>
      unwrap(
        await api.GET('/api/v1/phone-aliases', {
          params: { query: { status, cursor: pageParam, limit: 50 } },
          signal,
        }),
      ),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
  });
}

/** The instructions the agent hears on every call (ADR-0283), the active ones first. */
export function usePhoneLessons() {
  const api = useApiClient();
  return useQuery({
    queryKey: KEYS.lessons,
    queryFn: async ({ signal }) => unwrap(await api.GET('/api/v1/phone-lessons', { signal })),
  });
}

export function usePhoneLearningMutations() {
  const api = useApiClient();
  const queryClient = useQueryClient();
  const aliasesChanged = () => queryClient.invalidateQueries({ queryKey: KEYS.aliases });
  const lessonsChanged = () => queryClient.invalidateQueries({ queryKey: KEYS.lessons });
  return {
    teachAlias: useMutation({
      mutationFn: async (body: Schemas['PhoneAliasCreateRequestDto']) =>
        unwrap(
          await api.POST('/api/v1/phone-aliases', {
            params: { header: idempotencyKey(crypto.randomUUID()) },
            body,
          }),
        ),
      onSuccess: aliasesChanged,
    }),
    decideAlias: useMutation({
      mutationFn: async ({ id, status }: { id: number; status: 'ACTIVE' | 'REJECTED' }) =>
        unwrap(
          await api.POST('/api/v1/phone-aliases/{id}/decide', {
            params: { path: { id }, header: idempotencyKey(crypto.randomUUID()) },
            body: { status },
          }),
        ),
      onSuccess: aliasesChanged,
    }),
    teachLesson: useMutation({
      mutationFn: async (body: Schemas['PhoneLessonCreateRequestDto']) =>
        unwrap(
          await api.POST('/api/v1/phone-lessons', {
            params: { header: idempotencyKey(crypto.randomUUID()) },
            body,
          }),
        ),
      onSuccess: lessonsChanged,
    }),
    updateLesson: useMutation({
      mutationFn: async ({
        id,
        ...body
      }: { id: number } & Schemas['PhoneLessonUpdateRequestDto']) =>
        unwrap(await api.PUT('/api/v1/phone-lessons/{id}', { params: { path: { id } }, body })),
      onSuccess: lessonsChanged,
    }),
  };
}
