import { describe, expect, it } from 'vitest';
import { type LaterAttempt, type LaterEntry, LaterQueue, outcomeOf, unreachable } from './queue';

interface Entry extends LaterEntry {
  n: number;
}

const entry = (key: string, at: string, n = 0): Entry => ({
  key,
  writtenAt: at,
  status: 'waiting',
  problem: null,
  tries: 0,
  n,
});

function queueOf(stored: unknown, answers: Record<string, LaterAttempt<Entry>[]>) {
  const saved: (readonly Entry[])[] = [];
  const sent: string[] = [];
  const queue = new LaterQueue<Entry>({
    load: () => Promise.resolve(stored),
    save: (list) => {
      saved.push(list);
      return Promise.resolve();
    },
    isEntry: (value): value is Entry =>
      typeof value === 'object' && value !== null && typeof (value as Entry).key === 'string',
    send: (one) => {
      sent.push(one.key);
      const next = answers[one.key]?.shift();
      return Promise.resolve(next ?? { status: 0, problem: null });
    },
  });
  return { queue, saved, sent };
}

describe('outcomeOf', () => {
  it('drops a sent one, waits on no answer and server trouble, keeps a refusal', () => {
    expect(outcomeOf(201, null)).toBe('sent');
    expect(outcomeOf(0, null)).toBe('stop');
    expect(outcomeOf(502, null)).toBe('stop');
    expect(outcomeOf(401, null)).toBe('stop');
    expect(outcomeOf(409, { code: 'IDEMPOTENCY_KEY_IN_PROGRESS', status: 409 })).toBe('stop');
    expect(outcomeOf(409, { code: 'COUNT_STATE', status: 409 })).toBe('refused');
    expect(outcomeOf(422, { code: 'VALIDATION_FAILED', status: 422 })).toBe('refused');
  });

  it('calls no answer and the tunnel’s 5xx unreachable, a refusal not', () => {
    expect(unreachable({ code: 'NETWORK', status: 0 })).toBe(true);
    expect(unreachable({ code: 'INTERNAL_ERROR', status: 530 })).toBe(true);
    expect(unreachable({ code: 'ATTENDANCE_OUT_OF_RANGE', status: 409 })).toBe(false);
  });
});

describe('LaterQueue', () => {
  it('sends the oldest first, drops what arrived and stops when nothing answers', async () => {
    const { queue, sent } = queueOf(
      [entry('b', '2026-12-15T02:00:00.000Z'), entry('a', '2026-12-15T01:00:00.000Z')],
      { a: [{ status: 201, problem: null }], b: [{ status: 0, problem: null }] },
    );
    const run = await queue.run();
    expect(sent).toEqual(['a', 'b']);
    expect(run).toEqual({ sent: 1, stopped: true });
    expect(queue.getSnapshot().map((one) => [one.key, one.status, one.tries])).toEqual([
      ['b', 'waiting', 1],
    ]);
  });

  it('marks a refusal with its problem and goes on to the next', async () => {
    const refusal = { code: 'COUNT_STATE', status: 409 };
    const { queue, sent } = queueOf(
      [entry('a', '2026-12-15T01:00:00.000Z'), entry('b', '2026-12-15T02:00:00.000Z')],
      {
        a: [{ status: 409, problem: refusal, patch: { n: 7 } }],
        b: [{ status: 201, problem: null }],
      },
    );
    await queue.run();
    expect(sent).toEqual(['a', 'b']);
    expect(queue.getSnapshot()).toEqual([
      {
        ...entry('a', '2026-12-15T01:00:00.000Z', 7),
        status: 'refused',
        problem: refusal,
        tries: 1,
      },
    ]);
    // A refused one is not sent again by itself.
    await queue.run();
    expect(sent).toEqual(['a', 'b']);
  });

  it('keeps what is added before the stored list is read, and ignores damaged rows', async () => {
    const { queue, saved } = queueOf([entry('old', '2026-12-15T01:00:00.000Z'), 'junk'], {});
    await queue.add(entry('new', '2026-12-15T03:00:00.000Z'));
    expect(queue.getSnapshot().map((one) => one.key)).toEqual(['old', 'new']);
    expect(saved.at(-1)?.map((one) => one.key)).toEqual(['old', 'new']);
    expect(await queue.remove('old')).toBe(true);
    expect(queue.getSnapshot().map((one) => one.key)).toEqual(['new']);
  });
});
