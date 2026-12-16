import { Inject, Injectable } from '@nestjs/common';
import {
  ERKHET_OPENING_DEFAULT_DATE,
  ERKHET_STOCK_LIMITS,
  type ErkhetOpeningFailure,
  type ErkhetOpeningRefusal,
  type ErkhetRunStatus,
  type ErkhetStockDiffState,
} from '@tugeel/shared/erkhet';
import { nameKey } from '@tugeel/shared/text';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db, Tx } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { databaseErrorOf } from '../../../common/errors/problem-details';
import { JobsService } from '../../../common/jobs/jobs.service';
import { AuditService, type AuthContext, UserNamesService } from '../../identity';
import {
  type ErkhetStockRow,
  type ErkhetStockSummary,
  erkhetSettings,
  erkhetStockRuns,
} from '../schema';
import { ErkhetSettingsFlowService } from './erkhet-settings-flow.service';

type RunRow = typeof erkhetStockRuns.$inferSelect;

export interface ErkhetStockRun {
  id: number;
  status: ErkhetRunStatus;
  openingDate: string;
  correct: boolean;
  startedBy: string | null;
  createdAt: Date;
  finishedAt: Date | null;
  failure: ErkhetOpeningFailure | null;
  failureDetail: Record<string, string> | null;
  /** The summary without its rows (`rows()` pages them). */
  summary: Omit<ErkhetStockSummary, 'rows'> | null;
}

export interface ErkhetStockOverview {
  configured: boolean;
  /** The day held: the opening tie-out's day, or its default. */
  openingDate: string;
  active: ErkhetStockRun | null;
  latest: ErkhetStockRun | null;
  failed: ErkhetStockRun | null;
}

export type StockStart =
  | { started: true; refusal: null; run: ErkhetStockRun }
  | { started: false; refusal: ErkhetOpeningRefusal; run: null };

export interface StockRowsQuery {
  differs?: boolean;
  /** Erkhet's location code. */
  location?: string;
  q?: string;
  state?: ErkhetStockDiffState;
  offset?: number;
  limit?: number;
}

const ACTIVE: ErkhetRunStatus[] = ['QUEUED', 'RUNNING'];
const DEFAULT_LIMIT = 100;

/**
 * The stock tie-out (ADR-0370) in the api: starting a run and what the last one found. The work is
 * the worker's (`ErkhetStockFlowService`); nothing here reaches Erkhet.
 */
@Injectable()
export class ErkhetStockService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly jobs: JobsService,
    private readonly signIn: ErkhetSettingsFlowService,
    private readonly names: UserNamesService,
    private readonly audit: AuditService,
  ) {}

  async overview(): Promise<ErkhetStockOverview> {
    const saved = await this.signIn.saved();
    const [newest] = await this.db
      .select(runColumns)
      .from(erkhetStockRuns)
      .orderBy(desc(erkhetStockRuns.id))
      .limit(1);
    const [done] = await this.db
      .select(runColumns)
      .from(erkhetStockRuns)
      .where(eq(erkhetStockRuns.status, 'DONE'))
      .orderBy(desc(erkhetStockRuns.id))
      .limit(1);
    const rows = [newest, done].filter((row): row is RunHead => row !== undefined);
    const names = await this.names.namesOf(
      rows.map((row) => row.startedBy).filter((id): id is number => id !== null),
    );
    const view = (row: RunHead | undefined) => (row ? toView(row, names) : null);
    const stale = newest ? isInterrupted(newest) : false;
    return {
      configured: saved.account !== null,
      openingDate: await this.openingDate(this.db),
      active: newest && ACTIVE.includes(newest.status) && !stale ? view(newest) : null,
      latest: view(done),
      failed:
        newest && (newest.status === 'FAILED' || stale) && (!done || newest.id > done.id)
          ? {
              ...(view(newest) as ErkhetStockRun),
              ...(stale ? { status: 'FAILED' as const, failure: 'INTERRUPTED' as const } : {}),
            }
          : null,
    };
  }

  /** The latest finished run's rows, filtered and paged; null before any run finished. */
  async rows(
    query: StockRowsQuery,
  ): Promise<{ runId: number; total: number; data: ErkhetStockRow[] } | null> {
    const [done] = await this.db
      .select({ id: erkhetStockRuns.id, summary: erkhetStockRuns.summary })
      .from(erkhetStockRuns)
      .where(eq(erkhetStockRuns.status, 'DONE'))
      .orderBy(desc(erkhetStockRuns.id))
      .limit(1);
    if (!done?.summary) return null;
    const words = nameKey(query.q ?? '')
      .split(' ')
      .filter((word) => word !== '');
    const matches = done.summary.rows.filter((row) => {
      if (query.differs && row.state === 'AGREED') return false;
      if (query.state && row.state !== query.state) return false;
      if (query.location && row.location !== query.location) return false;
      if (words.length > 0) {
        const text = nameKey(
          [row.itemCodes.join(' '), row.itemName, row.sku ?? '', row.productName ?? ''].join(' '),
        );
        if (!words.every((word) => text.includes(word))) return false;
      }
      return true;
    });
    const offset = query.offset ?? 0;
    const limit = query.limit ?? DEFAULT_LIMIT;
    return {
      runId: done.id,
      total: matches.length,
      data: matches.slice(offset, offset + limit),
    };
  }

  /**
   * «Шалгах» (`correct` false) or «Шалгаад засах» (`correct` true, the differing rows only): a run
   * of the opening tie-out's day. The worker reads Erkhet and posts; this only queues it.
   */
  async start(ctx: AuthContext, input: { correct: boolean }): Promise<StockStart> {
    const refuse = (refusal: ErkhetOpeningRefusal): StockStart => ({
      started: false,
      refusal,
      run: null,
    });
    const saved = await this.signIn.saved();
    if (saved.account === null) return refuse('NOT_CONFIGURED');
    try {
      const row = await inTransaction(this.db, async (tx) => {
        await this.closeInterrupted(tx);
        const openingDate = await this.openingDate(tx);
        const [created] = await tx
          .insert(erkhetStockRuns)
          .values({ activeSlot: 1, openingDate, correct: input.correct, startedBy: ctx.userId })
          .returning(runColumns);
        if (!created) throw new Error('run insert returned no row');
        if (input.correct) {
          await this.audit.record(tx, ctx, {
            action: 'POST',
            entity: 'erkhet_stock_runs',
            entityId: created.id,
            after: { openingDate, correct: true },
          });
        }
        await this.jobs.enqueue(
          tx,
          'erkhet.stock',
          { runId: created.id },
          { singletonKey: `erkhet-stock-${created.id}` },
        );
        return created;
      });
      const names = await this.names.namesOf([ctx.userId]);
      return { started: true, refusal: null, run: toView(row, names) };
    } catch (error: unknown) {
      const database = databaseErrorOf(error);
      if (database?.code === '23505' && database.constraint === 'erkhet_stock_runs_one_active') {
        return refuse('RUNNING');
      }
      throw error;
    }
  }

  private async openingDate(executor: Db | Tx): Promise<string> {
    const [settings] = await executor
      .select({ openingDate: erkhetSettings.openingDate })
      .from(erkhetSettings)
      .where(eq(erkhetSettings.id, 1));
    return settings?.openingDate ?? ERKHET_OPENING_DEFAULT_DATE;
  }

  /** Closes a run that waited or ran past its time: its worker died with it. */
  private async closeInterrupted(tx: Tx): Promise<void> {
    await tx
      .update(erkhetStockRuns)
      .set({ status: 'FAILED', failure: 'INTERRUPTED', activeSlot: null, finishedAt: sql`now()` })
      .where(
        and(
          inArray(erkhetStockRuns.status, ACTIVE),
          sql`${erkhetStockRuns.createdAt} < now() - make_interval(mins => ${ERKHET_STOCK_LIMITS.staleMinutes})`,
        ),
      );
  }
}

/** A run without its rows: the page asks for those apart. */
const runColumns = {
  id: erkhetStockRuns.id,
  status: erkhetStockRuns.status,
  openingDate: erkhetStockRuns.openingDate,
  correct: erkhetStockRuns.correct,
  startedBy: erkhetStockRuns.startedBy,
  createdAt: erkhetStockRuns.createdAt,
  finishedAt: erkhetStockRuns.finishedAt,
  failure: erkhetStockRuns.failure,
  failureDetail: erkhetStockRuns.failureDetail,
  summary: sql<Omit<ErkhetStockSummary, 'rows'> | null>`${erkhetStockRuns.summary} - 'rows'`,
};

type RunHead = Pick<
  RunRow,
  | 'id'
  | 'status'
  | 'openingDate'
  | 'correct'
  | 'startedBy'
  | 'createdAt'
  | 'finishedAt'
  | 'failure'
  | 'failureDetail'
> & { summary: Omit<ErkhetStockSummary, 'rows'> | null };

function toView(row: RunHead, names: ReadonlyMap<number, string>): ErkhetStockRun {
  return {
    id: row.id,
    status: row.status,
    openingDate: row.openingDate,
    correct: row.correct,
    startedBy: row.startedBy === null ? null : (names.get(row.startedBy) ?? null),
    createdAt: row.createdAt,
    finishedAt: row.finishedAt,
    failure: row.failure,
    failureDetail: row.failureDetail,
    summary: row.summary,
  };
}

function isInterrupted(row: RunHead): boolean {
  return (
    ACTIVE.includes(row.status) &&
    Date.now() - row.createdAt.getTime() > ERKHET_STOCK_LIMITS.staleMinutes * 60_000
  );
}
