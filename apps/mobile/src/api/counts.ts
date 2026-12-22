import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { components } from '@tugeel/api-client';
import { discardLocal, localUpload } from '../device/upload-file';
import { userKey, writeJson } from '../device/storage';
import { useKeptFallback } from '../later/kept';
import { useSignedIn } from '../state/session';
import { ApiProblem, NETWORK, problemOf, unwrap } from './problem';

// «Тооллого» (ADR-0176 #4): a counter's own side of a count by product. Every number typed goes to
// the server at once, in the counter's open session; «Илгээх» adds the session to the count window.
// Without a connection the number waits on the phone and goes by itself later (ADR-0366).

type Schemas = components['schemas'];
export type OpenStockCount = Schemas['OpenStockCount'];
export type MyStockCount = Schemas['MyStockCount'];
export type StockCountEntry = Schemas['StockCountEntry'];
export type StockCountProductInfo = Schemas['StockCountProductInfo'];
export type RecountProduct = Schemas['StockCountRecountProduct'];
export type ProductUnit = Schemas['ProductUnit'];

const COUNTS = ['counts'] as const;
/** Clips already on the server whose number is not saved yet: local uri → file id. */
const sentClips = new Map<string, number>();

/** The counts being counted in the warehouses this person may see, with their own state in each. */
export function useOpenCounts() {
  const { session, server, me } = useSignedIn();
  const keptKey = userKey('openCounts', server, me.id);
  const query = useQuery({
    queryKey: [...COUNTS, 'open'],
    queryFn: async () => {
      const data = unwrap(await session.client.GET('/api/v1/stock-counts/open'));
      void writeJson(keptKey, data);
      return data;
    },
  });
  // Without the server the last list stands in (ADR-0366).
  const kept = useKeptFallback(keptKey, query);
  return Object.assign({}, query, kept);
}

/** The counts this person was called to and how they were marked (ADR-0393), newest first. */
export function useMyParticipation() {
  const { session } = useSignedIn();
  return useQuery({
    queryKey: [...COUNTS, 'participation'],
    queryFn: async () =>
      unwrap(await session.client.GET('/api/v1/stock-counts/participation/mine')),
  });
}

/** One count with this person's open session and what they have typed in it, newest first. */
export function useMyCount(id: number) {
  const { session, server, me } = useSignedIn();
  const keptKey = userKey(`myCount-${id}`, server, me.id);
  const query = useQuery({
    queryKey: [...COUNTS, id, 'mine'],
    enabled: Number.isInteger(id),
    queryFn: async () => {
      const data = unwrap(
        await session.client.GET('/api/v1/stock-counts/{id}/session', {
          params: { path: { id } },
        }),
      );
      void writeJson(keptKey, data);
      return data;
    },
  });
  // Without the server the last answer stands in (ADR-0366).
  const kept = useKeptFallback(keptKey, query);
  return Object.assign({}, query, kept);
}

/** What this count knows of one product: my number so far and, when the count shows it, the stock. */
export function useCountProductInfo(id: number, productId: number | null) {
  const { session } = useSignedIn();
  return useQuery({
    queryKey: [...COUNTS, id, 'product', productId],
    enabled: productId !== null,
    queryFn: async () =>
      unwrap(
        await session.client.GET('/api/v1/stock-counts/{id}/products/{productId}', {
          params: { path: { id, productId: productId ?? 0 } },
        }),
      ),
  });
}

/** The product's units still in use, the base unit first and then the smaller packs before the larger. */
export function useCountUnits(productId: number | null) {
  const { session } = useSignedIn();
  return useQuery({
    queryKey: [...COUNTS, 'units', productId],
    enabled: productId !== null,
    staleTime: 5 * 60_000,
    queryFn: async () =>
      unwrap(
        await session.client.GET('/api/v1/products/{id}', {
          params: { path: { id: productId ?? 0 } },
        }),
      ).units.filter((unit) => unit.supersededAt === null),
  });
}

type Session = ReturnType<typeof useSignedIn>['session'];

/** One typed number of a count, as the screen and the phone's queue (ADR-0366) send it. */
export interface CountEntryInput {
  key: string;
  productId: number;
  productUnitId: number;
  qty: string;
  /** The code it was scanned by; a product nobody had counted needs it (ADR-0281). */
  barcode: string | null;
  /** The clip just recorded, when the count takes videos (ADR-0282); sent first. */
  videoUri: string | null;
}

/** Sends one number (its clip first, when it has one); throws an ApiProblem when refused. */
export async function postCountEntry(
  session: Session,
  id: number,
  input: CountEntryInput,
): Promise<StockCountProductInfo> {
  let videoFileId: number | null =
    input.videoUri === null ? null : (sentClips.get(input.videoUri) ?? null);
  if (input.videoUri !== null && videoFileId === null) {
    const upload = await localUpload(input.videoUri);
    const issued = unwrap(
      await session.client.POST('/api/v1/files/presign', {
        body: {
          kind: 'inventory.count_video',
          contentType: 'video/mp4',
          sizeBytes: upload.size,
        },
      }),
    );
    const url = issued.uploadUrl.startsWith('/')
      ? `${session.server}${issued.uploadUrl}`
      : issued.uploadUrl;
    let sent: { status: number; body: string };
    try {
      sent = await upload.put(url, { ...issued.headers });
    } catch {
      throw new ApiProblem(NETWORK);
    }
    if (sent.status < 200 || sent.status >= 300) {
      throw new ApiProblem(problemOf(null, sent.status));
    }
    videoFileId = issued.fileId;
    // A save tried again sends the same file id under its key, not the clip a second time.
    sentClips.set(input.videoUri, videoFileId);
  }
  const answer = unwrap(
    await session.client.POST('/api/v1/stock-counts/{id}/session/entries', {
      params: { path: { id }, header: { 'Idempotency-Key': input.key } },
      body: {
        productId: input.productId,
        productUnitId: input.productUnitId,
        qty: input.qty,
        barcode: input.barcode,
        videoFileId,
      },
    }),
  );
  if (input.videoUri !== null) {
    sentClips.delete(input.videoUri);
    discardLocal(input.videoUri);
  }
  return answer;
}

export function useCountMutations(id: number) {
  const { session } = useSignedIn();
  const queryClient = useQueryClient();
  const refresh = () => void queryClient.invalidateQueries({ queryKey: COUNTS });
  const keep = (mine: MyStockCount) => queryClient.setQueryData([...COUNTS, id, 'mine'], mine);

  return {
    start: useMutation({
      mutationFn: async () =>
        unwrap(
          await session.client.POST('/api/v1/stock-counts/{id}/session', {
            params: { path: { id } },
          }),
        ),
      onSuccess: keep,
      onSettled: refresh,
    }),
    send: useMutation({
      mutationFn: async () =>
        unwrap(
          await session.client.POST('/api/v1/stock-counts/{id}/session/send', {
            params: { path: { id } },
          }),
        ),
      onSuccess: keep,
      onSettled: refresh,
    }),
    /** One typed number; the key is the form's, so a retried save is answered once. */
    add: useMutation({
      mutationFn: (input: CountEntryInput) => postCountEntry(session, id, input),
      onSettled: refresh,
    }),
    /** Takes back one of my own unsent numbers; it stays in the history, struck out. */
    takeBack: useMutation({
      mutationFn: async (entryId: number) =>
        unwrap(
          await session.client.POST('/api/v1/stock-counts/{id}/session/entries/{entryId}/void', {
            params: { path: { id, entryId } },
          }),
        ),
      onSettled: refresh,
    }),
  };
}
