import { useSyncExternalStore } from 'react';
import { Platform } from 'react-native';
import { ApiProblem, NETWORK, problemOf, unwrap } from '../api/problem';
import { discardLocal, localUpload } from '../device/upload-file';
import type { useSignedIn } from '../state/session';
import { type PartAnswer, PartRefused, sendInParts } from './part-upload';

type StaffSession = ReturnType<typeof useSignedIn>['session'];

/** A counter video on its way to the server, or one that could not be sent yet. */
export interface PendingVideo {
  /** The Idempotency-Key of its photo row: a send tried again never makes a second row. */
  key: string;
  uri: string;
  shotAt: string;
  /** Known once the file was measured. */
  size: number | null;
  /** Bytes the server has so far; a send started again goes on from them. */
  sent: number;
  status: 'sending' | 'failed';
}

interface Job extends PendingVideo {
  session: StaffSession;
  /** The upload that already arrived, so only the last step is tried again. */
  fileId: number | null;
  /** The upload slot a send in parts fills: kept, so «Дахин илгээх» goes on where it stopped. */
  slot: { fileId: number; partUrl: string; base: string } | null;
  onSent: () => void;
}

/** A send that failed is tried again by itself after these waits, then waits for the person. */
const RETRY_WAITS_MS = [5_000, 20_000, 60_000] as const;

// The queue lives outside the screens (ADR-0312): a video of several minutes goes up over a slow
// line while the seller works on in the app; leaving the screen does not stop it. It is the app's
// memory only: an app closed mid-send loses what was not sent, and the video is recorded again.
let jobs: Job[] = [];
let view: PendingVideo[] = [];
const listeners = new Set<() => void>();

function publish(): void {
  view = jobs.map(({ key, uri, shotAt, size, sent, status }) => ({
    key,
    uri,
    shotAt,
    size,
    sent,
    status,
  }));
  for (const listener of listeners) listener();
}

function patch(key: string, change: Partial<Job>): void {
  jobs = jobs.map((job) => (job.key === key ? { ...job, ...change } : job));
  publish();
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** How long one part may take; the store's slowest line carries a part in some ten seconds. */
const PART_TIMEOUT_MS = 60_000;
const LAN_PROBE_MS = 2_500;

/** Whether this phone reaches the server on the store's own network now (on its Wi-Fi). */
async function reachesLan(origin: string): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), LAN_PROBE_MS);
  try {
    return (await fetch(`${origin}/health`, { signal: controller.signal })).ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

function partAnswer(sent: { status: number; body: string }): PartAnswer {
  let received = 0;
  let done = false;
  try {
    const body = JSON.parse(sent.body) as { received?: unknown; done?: unknown };
    if (typeof body.received === 'number') received = body.received;
    done = body.done === true;
  } catch {
    // An answer that is not the server's JSON (a proxy's page) counts as no answer.
    return { status: sent.status >= 200 && sent.status < 300 ? 502 : sent.status, received, done };
  }
  return { status: sent.status, received, done };
}

async function sendOnce(job: Job): Promise<void> {
  const { session } = job;
  let fileId = job.fileId;
  if (fileId === null) {
    const upload = await localUpload(job.uri);
    patch(job.key, { size: upload.size });
    let slot = job.slot;
    if (slot === null) {
      const issued = unwrap(
        await session.client.POST('/api/v1/files/presign', {
          body: { kind: 'facility.shelf_video', contentType: 'video/mp4', sizeBytes: upload.size },
        }),
      );
      if (!issued.partUrl) {
        // A server from before the parts: the whole file in one request, as before.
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
        fileId = issued.fileId;
      } else {
        // On the store's Wi-Fi the bytes go straight to the server, not out and back in over the
        // store's one slow line. The page of a browser (https) may not call a plain address.
        const lan =
          Platform.OS !== 'web' && issued.lanOrigin && (await reachesLan(issued.lanOrigin))
            ? issued.lanOrigin
            : null;
        slot = { fileId: issued.fileId, partUrl: issued.partUrl, base: lan ?? session.server };
        patch(job.key, { slot });
      }
    }
    if (slot !== null) {
      const filled = slot;
      let base = filled.base;
      try {
        await sendInParts({
          size: upload.size,
          put: async (offset, length) => {
            const address = filled.partUrl.startsWith('/')
              ? `${base}${filled.partUrl}`
              : filled.partUrl;
            try {
              return partAnswer(
                await upload.putPart(
                  `${address}&offset=${offset}`,
                  offset,
                  length,
                  PART_TIMEOUT_MS,
                ),
              );
            } catch (error) {
              // The phone left the store's Wi-Fi mid-send: the rest goes the public way.
              if (base !== session.server) {
                base = session.server;
                patch(job.key, { slot: { ...filled, base } });
              }
              throw error;
            }
          },
          onProgress: (received) => patch(job.key, { sent: received }),
        });
      } catch (error) {
        // A slot the server no longer takes (cleaned up, refused) is asked for anew next time.
        if (error instanceof PartRefused) patch(job.key, { slot: null, sent: 0 });
        throw new ApiProblem(NETWORK);
      }
      fileId = filled.fileId;
    }
    if (fileId === null) throw new ApiProblem(NETWORK);
    patch(job.key, { fileId });
  }
  unwrap(
    await session.client.POST('/api/v1/facility/photos', {
      params: { header: { 'Idempotency-Key': job.key } },
      body: { fileId, kind: 'SHELF', media: 'VIDEO', deviceTakenAt: job.shotAt },
    }),
  );
}

async function run(key: string): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    const job = jobs.find((one) => one.key === key);
    if (!job) return;
    try {
      await sendOnce(job);
      jobs = jobs.filter((one) => one.key !== key);
      publish();
      discardLocal(job.uri);
      job.onSent();
      return;
    } catch {
      const pause = RETRY_WAITS_MS[attempt];
      if (pause === undefined) {
        patch(key, { status: 'failed' });
        return;
      }
      await wait(pause);
    }
  }
}

/** Starts sending a video just recorded; `onSent` runs once the server has it. */
export function sendVideo(
  session: StaffSession,
  video: { key: string; uri: string; shotAt: string },
  onSent: () => void,
): void {
  jobs = [
    ...jobs,
    {
      ...video,
      size: null,
      sent: 0,
      status: 'sending',
      session,
      fileId: null,
      slot: null,
      onSent,
    },
  ];
  publish();
  void run(video.key);
}

/** «Дахин илгээх» on a video that could not be sent. */
export function retryVideo(key: string): void {
  if (!jobs.some((job) => job.key === key && job.status === 'failed')) return;
  patch(key, { status: 'sending' });
  void run(key);
}

/** «Устгах» on a video that could not be sent: it is dropped from the phone. */
export function discardVideo(key: string): void {
  const job = jobs.find((one) => one.key === key && one.status === 'failed');
  if (!job) return;
  jobs = jobs.filter((one) => one.key !== key);
  publish();
  discardLocal(job.uri);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The videos still on their way, oldest first. */
export function usePendingVideos(): PendingVideo[] {
  return useSyncExternalStore(
    subscribe,
    () => view,
    () => view,
  );
}
