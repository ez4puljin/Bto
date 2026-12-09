import { describe, expect, it } from 'vitest';
import { type PartAnswer, PartRefused, PartsStalled, sendInParts } from './part-upload';

/** A server that keeps what arrived and takes a part only where its copy ends. */
function server(size: number) {
  let have = 0;
  return {
    get have() {
      return have;
    },
    take(offset: number, length: number): PartAnswer {
      if (offset === have) have += length;
      return { status: 200, received: have, done: have === size };
    },
  };
}

const noWait = () => Promise.resolve();

describe('sendInParts', () => {
  it('sends a file part by part and reports each step', async () => {
    const remote = server(250);
    const seen: number[] = [];
    await sendInParts({
      size: 250,
      partBytes: 100,
      put: (offset, length) => Promise.resolve(remote.take(offset, length)),
      onProgress: (received) => seen.push(received),
      wait: noWait,
    });
    expect(remote.have).toBe(250);
    expect(seen).toEqual([100, 200, 250]);
  });

  it('goes on from what the server has after a part whose answer was lost', async () => {
    const remote = server(300);
    let calls = 0;
    const offsets: number[] = [];
    await sendInParts({
      size: 300,
      partBytes: 100,
      put: (offset, length) => {
        calls += 1;
        offsets.push(offset);
        const answer = remote.take(offset, length);
        // The second part arrives, its answer does not.
        if (calls === 2) return Promise.reject(new Error('cut'));
        return Promise.resolve(answer);
      },
      wait: noWait,
    });
    expect(remote.have).toBe(300);
    // The lost part is offered again at 100, the server says 200, and the rest follows.
    expect(offsets).toEqual([0, 100, 100, 200]);
  });

  it('finishes a file whose bytes all arrived before the send was started again', async () => {
    let have = 300;
    const lengths: number[] = [];
    await sendInParts({
      size: 300,
      partBytes: 100,
      put: (offset, length) => {
        lengths.push(length);
        if (offset === have) have += length;
        return Promise.resolve({ status: 200, received: have, done: offset === 300 });
      },
      wait: noWait,
    });
    expect(lengths).toEqual([100, 0]);
  });

  it('gives up after the waits ran out without an answer, and at once on a refusal', async () => {
    const waits: number[] = [];
    await expect(
      sendInParts({
        size: 10,
        put: () => Promise.reject(new Error('no line')),
        wait: (ms) => {
          waits.push(ms);
          return Promise.resolve();
        },
      }),
    ).rejects.toBeInstanceOf(PartsStalled);
    expect(waits).toEqual([2_000, 5_000, 10_000, 20_000, 30_000]);
    await expect(
      sendInParts({
        size: 10,
        put: () => Promise.resolve({ status: 403, received: 0, done: false }),
        wait: noWait,
      }),
    ).rejects.toBeInstanceOf(PartRefused);
  });
});
