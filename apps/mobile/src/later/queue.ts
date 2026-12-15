import type { AppProblem } from '../api/problem';

/**
 * What the phone keeps to send once the server answers again (ADR-0366): a stocktake's numbers and
 * the attendance punches pressed without a connection. Each entry carries its own Idempotency-Key,
 * written to the phone before any request leaves, so a send repeated after a lost answer is
 * answered once. Pure here; each kind's provider gives it the storage and the request.
 */

/** `waiting`: not on the server yet; `refused`: the server said no (kept, shown, removable). */
export type LaterStatus = 'waiting' | 'refused';

export interface LaterEntry {
  /** Its id; a stocktake number's Idempotency-Key too. */
  key: string;
  /** When it was made, by the phone's clock (ISO): the order of sending. */
  writtenAt: string;
  status: LaterStatus;
  problem: AppProblem | null;
  tries: number;
}

/** One send's answer as the queue reads it, and what the entry learnt on the way. */
export interface LaterAttempt<E> {
  /** The HTTP status; 0 without an answer. */
  status: number;
  problem: AppProblem | null;
  /** Kept on the entry whatever the outcome (a product found by its barcode). */
  patch?: Partial<E>;
}

/**
 * The server could not be reached: no answer at all, or the tunnel's or the proxy's 5xx while the
 * server is off. What the phone then keeps to send later.
 */
export function unreachable(problem: AppProblem): boolean {
  return problem.status === 0 || problem.status >= 500;
}

/** `sent`: drop it; `stop`: no server now, try later; `refused`: keep it with its problem. */
export type LaterOutcome = 'sent' | 'stop' | 'refused';

export function outcomeOf(status: number, problem: AppProblem | null): LaterOutcome {
  if (status >= 200 && status < 300) return 'sent';
  // No answer, the server failing, the session ended: the same key goes again later.
  if (status === 0 || status >= 500 || status === 401 || status === 408 || status === 429) {
    return 'stop';
  }
  if (status === 409 && problem?.code === 'IDEMPOTENCY_KEY_IN_PROGRESS') return 'stop';
  return 'refused';
}

export interface LaterIO<E extends LaterEntry> {
  load(): Promise<unknown>;
  save(list: readonly E[]): Promise<void>;
  isEntry(value: unknown): value is E;
  send(entry: E): Promise<LaterAttempt<E>>;
}

export interface LaterRun {
  sent: number;
  /** Stopped because the server did not answer. */
  stopped: boolean;
}

const sortByWritten = <E extends LaterEntry>(list: readonly E[]): E[] =>
  [...list].sort((a, b) => (a.writtenAt < b.writtenAt ? -1 : a.writtenAt > b.writtenAt ? 1 : 0));

/**
 * One kind's entries for one user on one server, in one stored list. Sends one at a time, oldest
 * first: no answer stops the run (the next one starts on the next chance), a refusal marks its
 * entry and the run goes on.
 */
export class LaterQueue<E extends LaterEntry> {
  private list: E[] = [];
  private readonly listeners = new Set<() => void>();
  private running: Promise<LaterRun> | null = null;
  private disposed = false;
  /** The entry whose request is out. */
  private sendingKey: string | null = null;
  readonly ready: Promise<void>;
  private readonly io: LaterIO<E>;

  constructor(io: LaterIO<E>) {
    this.io = io;
    this.ready = io
      .load()
      .catch(() => null)
      .then((value) => {
        const stored = Array.isArray(value) ? value.filter((one) => io.isEntry(one)) : [];
        // Anything added before the read is kept with what was stored.
        const known = new Set(stored.map((one) => one.key));
        this.set(sortByWritten([...stored, ...this.list.filter((one) => !known.has(one.key))]));
      });
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): readonly E[] => this.list;

  hasWaiting(): boolean {
    return this.list.some((entry) => entry.status === 'waiting');
  }

  dispose(): void {
    this.disposed = true;
  }

  async add(entry: E): Promise<void> {
    await this.ready;
    if (this.list.some((one) => one.key === entry.key)) return;
    this.set(sortByWritten([...this.list, entry]));
    await this.persist();
  }

  /** Removes an entry (never one whose request is out: the run holds it). */
  async remove(key: string): Promise<boolean> {
    await this.ready;
    if (this.sendingKey === key) return false;
    const next = this.list.filter((one) => one.key !== key);
    if (next.length === this.list.length) return false;
    this.set(next);
    await this.persist();
    return true;
  }

  run(): Promise<LaterRun> {
    this.running ??= this.runOnce().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async runOnce(): Promise<LaterRun> {
    await this.ready;
    const report: LaterRun = { sent: 0, stopped: false };
    const tried = new Set<string>();
    for (;;) {
      if (this.disposed) break;
      const next = this.list.find((one) => one.status === 'waiting' && !tried.has(one.key));
      if (!next) break;
      tried.add(next.key);
      this.sendingKey = next.key;
      let attempt: LaterAttempt<E>;
      try {
        attempt = await this.io.send(next);
      } catch {
        attempt = { status: 0, problem: null };
      } finally {
        this.sendingKey = null;
      }
      const outcome = outcomeOf(attempt.status, attempt.problem);
      const now = this.list.find((one) => one.key === next.key);
      if (outcome === 'sent') {
        this.set(this.list.filter((one) => one.key !== next.key));
        report.sent += 1;
      } else if (now) {
        const changed: E = {
          ...now,
          ...attempt.patch,
          tries: now.tries + 1,
          status: outcome === 'refused' ? 'refused' : 'waiting',
          problem: outcome === 'refused' ? attempt.problem : null,
        };
        this.set(this.list.map((one) => (one.key === next.key ? changed : one)));
      }
      await this.persist();
      if (outcome === 'stop') {
        report.stopped = true;
        break;
      }
    }
    return report;
  }

  private async persist(): Promise<void> {
    try {
      await this.io.save(this.list);
    } catch {
      // Kept in memory: written again at the next change.
    }
  }

  private set(list: E[]): void {
    this.list = list;
    for (const listener of this.listeners) listener();
  }
}
