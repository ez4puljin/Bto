import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { EdgeConfig } from '../config/edge-env';
import { EDGE_DB, type EdgeDb } from '../db/edge-db';
import { edgeState } from '../db/schema';
import { EbarimtService } from '../ebarimt/ebarimt.service';
import { WholesaleRelayService } from '../ebarimt/wholesale-relay.service';
import { CentralClient, CentralError } from './central.client';
import { CustomerStore } from './customer.store';
import { LoyaltyStore } from './loyalty.store';
import { OutboxService } from './outbox.service';
import { EdgeShiftsService } from './shifts.service';
import { SnapshotStore } from './snapshot.store';
import { VoucherStore } from './voucher.store';

const BATCH = 50;
const HEARTBEAT_MS = 30_000;
/** A shift left open past its day is looked for every minute (ADR-0346). */
const DAY_END_MS = 60_000;
/**
 * The store PosAPI: due receipts every 10 s; its own facts every 5 minutes, with a send to the tax
 * office when its last one is six hours old (ADR-0065).
 */
const EBARIMT_MS = 10_000;
const POSAPI_INFO_MS = 5 * 60_000;
/** The wholesale relay (ADR-0185): asks the centre every 5 s, sooner after work, later when it is away. */
const RELAY_MS = 5_000;
const RELAY_AWAY_MS = 15_000;
const DEFAULT_PULL_MS = 60_000;
/** After a failed call: wait longer each time, up to a minute. */
const MAX_BACKOFF_MS = 60_000;

/** What one push did: nothing to send, sent (with how many applied or rejected), or failed. */
export type PushResult =
  | { state: 'idle' }
  | { state: 'sent'; applied: number; rejected: number }
  | { state: 'failed'; error: string };

/**
 * The edge's three loops (ADR-0063 #4, ADR-0067): pull the snapshot, push the outbox in order,
 * beat the heart. In-process timers (no pg-boss on the edge); each loop waits for its own last
 * run, and a failure only slows it down. Tests turn the timers off and call the steps.
 */
@Injectable()
export class SyncRunner implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(SyncRunner.name);
  private readonly timers = new Set<NodeJS.Timeout>();
  private stopped = false;
  private pushBackoff = 0;
  private pushing: Promise<PushResult> | null = null;

  constructor(
    @Inject(EDGE_DB) private readonly db: EdgeDb,
    private readonly config: EdgeConfig,
    private readonly central: CentralClient,
    private readonly outbox: OutboxService,
    private readonly store: SnapshotStore,
    private readonly ebarimt: EbarimtService,
    private readonly customers: CustomerStore,
    private readonly vouchers: VoucherStore,
    private readonly loyalty: LoyaltyStore,
    private readonly relay: WholesaleRelayService,
    private readonly shifts: EdgeShiftsService,
  ) {}

  onApplicationBootstrap(): void {
    if (!this.config.get('EDGE_TIMERS')) return;
    this.loop('pull', 0, async () => {
      await this.pullOnce();
      const seconds = this.store.peek()?.snapshot.settings.snapshotIntervalSec;
      return seconds ? seconds * 1_000 : DEFAULT_PULL_MS;
    });
    this.loop('push', 1_000, async () => {
      const result = await this.pushOnce();
      if (result.state === 'failed') {
        this.pushBackoff = Math.min(MAX_BACKOFF_MS, Math.max(2_000, this.pushBackoff * 2));
        return this.pushBackoff;
      }
      this.pushBackoff = 0;
      return result.state === 'sent' ? 0 : this.config.get('EDGE_PUSH_INTERVAL_MS');
    });
    this.loop('heartbeat', 5_000, async () => {
      await this.heartbeatOnce();
      return HEARTBEAT_MS;
    });
    // Owner 2026-12-12 (ADR-0346): the system closes a shift its day ended without.
    this.loop('day-end', 15_000, async () => {
      const closed = await this.shifts.closeStale();
      if (closed > 0) this.logger.log({ closed }, 'shifts closed at the end of their day');
      return DAY_END_MS;
    });
    if (!this.ebarimt.enabled) return;
    this.loop('posapi-info', 2_000, async () => {
      await this.ebarimt.sendIfStale();
      return POSAPI_INFO_MS;
    });
    this.loop('ebarimt', 3_000, async () => {
      const tried = await this.ebarimt.runDue();
      return tried > 0 ? 1_000 : EBARIMT_MS;
    });
    if (!this.relay.enabled) return;
    this.loop('ebarimt-relay', 4_000, async () => {
      const step = await this.relay.runOnce();
      return step === 'worked' ? 500 : step === 'failed' ? RELAY_AWAY_MS : RELAY_MS;
    });
  }

  onApplicationShutdown(): void {
    this.stopped = true;
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
  }

  /**
   * Fetches the snapshot unless the centre says the edge already holds it, then the customers a
   * till may charge (ADR-0109) the same way; the answer is the snapshot's.
   */
  async pullOnce(): Promise<'changed' | 'unchanged' | 'failed'> {
    try {
      const answer = await this.central.snapshot(this.store.version());
      await this.store.apply(
        answer.changed ? answer.snapshot : null,
        answer.changed ? undefined : answer.generatedAt,
      );
      await this.noteContact(null);
      await this.pullCustomersOnce();
      await this.pullVouchersOnce();
      await this.pullLoyaltyOnce();
      return answer.changed ? 'changed' : 'unchanged';
    } catch (error: unknown) {
      await this.noteContact(describe(error));
      return 'failed';
    }
  }

  /** The customer feed alone; a failure leaves the last one in force. */
  async pullCustomersOnce(): Promise<'changed' | 'unchanged' | 'failed'> {
    try {
      const answer = await this.central.customers(this.customers.version());
      await this.customers.apply(answer.changed ? answer.feed : null);
      return answer.changed ? 'changed' : 'unchanged';
    } catch (error: unknown) {
      this.logger.warn({ error: describe(error) }, 'customer feed not pulled');
      return 'failed';
    }
  }

  /** The coupons and partner vouchers alone (ADR-0110); a failure leaves the last ones in force. */
  async pullVouchersOnce(): Promise<'changed' | 'unchanged' | 'failed'> {
    try {
      const answer = await this.central.vouchers(this.vouchers.version());
      await this.vouchers.apply(answer.changed ? answer.feed : null);
      return answer.changed ? 'changed' : 'unchanged';
    } catch (error: unknown) {
      this.logger.warn({ error: describe(error) }, 'voucher feed not pulled');
      return 'failed';
    }
  }

  /** The bonus card's members and tiers alone (ADR-0112); a failure leaves the last ones in force. */
  async pullLoyaltyOnce(): Promise<'changed' | 'unchanged' | 'failed'> {
    try {
      const answer = await this.central.loyalty(this.loyalty.version());
      await this.loyalty.apply(answer.changed ? answer.feed : null);
      return answer.changed ? 'changed' : 'unchanged';
    } catch (error: unknown) {
      this.logger.warn({ error: describe(error) }, 'bonus card feed not pulled');
      return 'failed';
    }
  }

  /** Sends the oldest pending documents, at most one push at a time. */
  pushOnce(): Promise<PushResult> {
    if (!this.pushing) {
      this.pushing = this.push().finally(() => {
        this.pushing = null;
      });
    }
    return this.pushing;
  }

  async heartbeatOnce(): Promise<boolean> {
    try {
      const counts = await this.outbox.counts();
      await this.central.heartbeat({
        appVersion: this.config.get('APP_VERSION'),
        backlog: counts.pending,
        clockSkewMs: null,
        snapshotVersion: this.store.version(),
        posapi: await this.ebarimt.info(),
      });
      await this.noteContact(null);
      return true;
    } catch (error: unknown) {
      await this.noteContact(describe(error));
      return false;
    }
  }

  private async push(): Promise<PushResult> {
    const batch = await this.outbox.pending(BATCH);
    if (batch.length === 0) return { state: 'idle' };
    try {
      const answer = await this.central.push(batch.map((event) => event.payload));
      await this.outbox.settle(batch, answer.results, answer.serverTime);
      const now = new Date();
      await this.db
        .update(edgeState)
        .set({ lastPushAt: now, lastContactAt: now, lastError: null, updatedAt: now })
        .where(eq(edgeState.id, 1));
      const rejected = answer.results.filter((result) => result.status === 'REJECTED').length;
      if (rejected) this.logger.warn({ rejected }, 'the centre refused documents; they are parked');
      return { state: 'sent', applied: answer.results.length - rejected, rejected };
    } catch (error: unknown) {
      const message = describe(error);
      await this.outbox.failed(batch, message);
      await this.noteContact(message);
      return { state: 'failed', error: message };
    }
  }

  private async noteContact(error: string | null): Promise<void> {
    const now = new Date();
    await this.db
      .insert(edgeState)
      .values({
        id: 1,
        ...(error ? { lastError: error } : { lastContactAt: now, lastError: null }),
      })
      .onConflictDoUpdate({
        target: edgeState.id,
        set: error
          ? { lastError: error, updatedAt: now }
          : { lastContactAt: now, lastError: null, updatedAt: now },
      });
  }

  private loop(name: string, firstDelayMs: number, step: () => Promise<number>): void {
    const run = async () => {
      if (this.stopped) return;
      let next = DEFAULT_PULL_MS;
      try {
        next = await step();
      } catch (error: unknown) {
        this.logger.error({ loop: name, error: describe(error) }, 'sync loop failed');
      }
      if (this.stopped) return;
      const timer = setTimeout(() => {
        this.timers.delete(timer);
        void run();
      }, next);
      this.timers.add(timer);
    };
    const first = setTimeout(() => {
      this.timers.delete(first);
      void run();
    }, firstDelayMs);
    this.timers.add(first);
  }
}

function describe(error: unknown): string {
  if (error instanceof CentralError) return error.message;
  return error instanceof Error ? error.message : String(error);
}
