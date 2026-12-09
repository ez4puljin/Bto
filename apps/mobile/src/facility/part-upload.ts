/** What the server says after a part: how many bytes of the file it has, and whether that is all. */
export interface PartAnswer {
  status: number;
  received: number;
  done: boolean;
}

/** One request carries this much: at the store's slowest line (about 50 kB/s) some ten seconds. */
export const PART_BYTES = 512 * 1024;

/** A part that got no answer is tried again after these waits; then the send counts as failed. */
export const PART_RETRY_WAITS_MS = [2_000, 5_000, 10_000, 20_000, 30_000] as const;

/** The server refused the upload itself (its signature, its size): trying again cannot help. */
export class PartRefused extends Error {
  readonly status: number;

  constructor(status: number) {
    super(`part refused: ${status}`);
    this.name = 'PartRefused';
    this.status = status;
  }
}

/** The line gave no answer several times in a row; what arrived stays on the server. */
export class PartsStalled extends Error {
  constructor() {
    super('parts stalled');
    this.name = 'PartsStalled';
  }
}

/**
 * Sends a file in parts (ADR-0315): each request carries the bytes from where the server's copy
 * ends, and the answer says where it ends now, so a request cut on its way costs only its own
 * bytes and a send started again goes on from what already arrived. Ends when the server says
 * `done`; throws `PartsStalled` after the waits ran out without an answer, `PartRefused` on a 4xx.
 */
export async function sendInParts(input: {
  size: number;
  /** Sends the bytes `[offset, offset + length)`; throws when no answer came. */
  put: (offset: number, length: number) => Promise<PartAnswer>;
  onProgress?: (received: number) => void;
  wait?: (ms: number) => Promise<void>;
  partBytes?: number;
}): Promise<void> {
  const wait = input.wait ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  const partBytes = input.partBytes ?? PART_BYTES;
  let offset = 0;
  let stalls = 0;
  for (;;) {
    const answer = await input
      .put(offset, Math.max(0, Math.min(partBytes, input.size - offset)))
      .catch(() => null);
    if (answer && answer.status >= 400 && answer.status < 500 && answer.status !== 408) {
      throw new PartRefused(answer.status);
    }
    const answered = answer !== null && answer.status >= 200 && answer.status < 300;
    if (answered && answer.done) {
      input.onProgress?.(input.size);
      return;
    }
    const received = answered ? Math.min(answer.received, input.size) : null;
    // An answer that moves the place (forward, or back to what the server really has) is progress.
    if (received !== null && received !== offset) {
      stalls = 0;
      offset = received;
      input.onProgress?.(offset);
      continue;
    }
    const pause = PART_RETRY_WAITS_MS[stalls];
    if (pause === undefined) throw new PartsStalled();
    stalls += 1;
    await wait(pause);
  }
}
