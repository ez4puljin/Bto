import { Inject, Injectable } from '@nestjs/common';
import {
  ERKHET_OPENING_DEFAULT_DATE,
  ERKHET_OPENING_LIMITS,
  type ErkhetOpeningFailure,
  type ErkhetOpeningRefusal,
  type ErkhetRunStatus,
} from '@tugeel/shared/erkhet';
import { businessDate, isIsoDate } from '@tugeel/shared/time';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db, Tx } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { invalid } from '../../../common/errors/app-error';
import { databaseErrorOf } from '../../../common/errors/problem-details';
import { JobsService } from '../../../common/jobs/jobs.service';
import { type Actor, AuditService, type AuthContext, UserNamesService } from '../../identity';
import {
  type ErkhetOpeningSummary,
  type ErkhetRunTrigger,
  erkhetOpeningRuns,
  erkhetSettings,
} from '../schema';
import { ErkhetSettingsFlowService } from './erkhet-settings-flow.service';

type RunRow = typeof erkhetOpeningRuns.$inferSelect;

export interface ErkhetOpeningRun {
  id: number;
  status: ErkhetRunStatus;
  trigger: ErkhetRunTrigger;
  openingDate: string;
  correct: boolean;
  startedBy: string | null;
  createdAt: Date;
  finishedAt: Date | null;
  failure: ErkhetOpeningFailure | null;
  failureDetail: Record<string, string> | null;
  summary: ErkhetOpeningSummary | null;
}

export interface ErkhetOpeningOverview {
  /** A complete sign-in is saved. */
  configured: boolean;
  /** The day held; null: the tie-out was never started (the page offers the default day). */
  openingDate: string | null;
  defaultDate: string;
  /** The night's run posts what differs. */
  correct: boolean;
  /** Who the corrections are posted as. */
  poster: string | null;
  /** The night's switch of «Эрхэт тулгалт»; the tie-out follows it. */
  nightly: boolean;
  active: ErkhetOpeningRun | null;
  latest: ErkhetOpeningRun | null;
  /** The latest run, when it failed after `latest`. */
  failed: ErkhetOpeningRun | null;
}

export type OpeningStart =
  | { started: true; refusal: null; run: ErkhetOpeningRun }
  | { started: false; refusal: ErkhetOpeningRefusal; run: null };

const ACTIVE: ErkhetRunStatus[] = ['QUEUED', 'RUNNING'];

/**
 * The opening tie-out (ADR-0297) in the api: its settings, starting a run and what the last one
 * found. The work is the worker's (`ErkhetOpeningFlowService`); nothing here reaches Erkhet.
 */
@Injectable()
export class ErkhetOpeningService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly jobs: JobsService,
    private readonly signIn: ErkhetSettingsFlowService,
    private readonly names: UserNamesService,
    private readonly audit: AuditService,
  ) {}

  async overview(): Promise<ErkhetOpeningOverview> {
    const saved = await this.signIn.saved();
    const [settings] = await this.db.select().from(erkhetSettings).where(eq(erkhetSettings.id, 1));
    const [newest] = await this.db
      .select()
      .from(erkhetOpeningRuns)
      .orderBy(desc(erkhetOpeningRuns.id))
      .limit(1);
    const [done] = await this.db
      .select()
      .from(erkhetOpeningRuns)
      .where(eq(erkhetOpeningRuns.status, 'DONE'))
      .orderBy(desc(erkhetOpeningRuns.id))
      .limit(1);
    const rows = [newest, done].filter((row): row is RunRow => row !== undefined);
    const poster = settings?.openingPoster ?? null;
    const names = await this.names.namesOf([
      ...rows.map((row) => row.startedBy).filter((id): id is number => id !== null),
      ...(poster === null ? [] : [poster]),
    ]);
    const view = (row: RunRow | undefined) => (row ? toView(row, names) : null);
    const stale = newest ? isInterrupted(newest) : false;
    return {
      configured: saved.account !== null,
      openingDate: settings?.openingDate ?? null,
      defaultDate: ERKHET_OPENING_DEFAULT_DATE,
      // Corrections need someone to post them as: until «Шалгаад засах» named one, the night only looks.
      correct: (settings?.openingCorrect ?? true) && poster !== null,
      poster: poster === null ? null : (names.get(poster) ?? null),
      nightly: settings?.nightly ?? true,
      active: newest && ACTIVE.includes(newest.status) && !stale ? view(newest) : null,
      latest: view(done),
      failed:
        newest && (newest.status === 'FAILED' || stale) && (!done || newest.id > done.id)
          ? {
              ...(view(newest) as ErkhetOpeningRun),
              ...(stale ? { status: 'FAILED' as const, failure: 'INTERRUPTED' as const } : {}),
            }
          : null,
    };
  }

  /**
   * Whether the night's run posts what differs. Turning it on names this person as the poster of
   * the night's corrections.
   */
  async updateSettings(
    ctx: AuthContext,
    input: { correct?: boolean; openingDate?: string },
  ): Promise<ErkhetOpeningOverview> {
    if (input.openingDate !== undefined) {
      if (!isIsoDate(input.openingDate) || input.openingDate > businessDate()) {
        throw invalid('openingDate', 'date', 'a day up to today');
      }
    }
    await inTransaction(this.db, async (tx) => {
      const [before] = await tx.select().from(erkhetSettings).where(eq(erkhetSettings.id, 1));
      if (!before) throw invalid('correct', 'configured', 'save the Erkhet sign-in first');
      const next = {
        openingCorrect: input.correct ?? before.openingCorrect,
        openingDate: input.openingDate ?? before.openingDate,
        openingPoster: (input.correct ?? before.openingCorrect) ? ctx.userId : before.openingPoster,
      };
      await tx.update(erkhetSettings).set(next).where(eq(erkhetSettings.id, 1));
      await this.audit.record(tx, ctx, {
        action: 'UPDATE',
        entity: 'erkhet_settings',
        entityId: 1,
        before: {
          openingCorrect: before.openingCorrect,
          openingDate: before.openingDate,
          openingPoster: before.openingPoster,
        },
        after: next,
      });
    });
    return this.overview();
  }

  /**
   * «Шалгах» (`correct` false) or «Шалгаад засах»: a run of the day the settings name, or the
   * default day, which it then keeps for the night's runs. A correcting run names this person as
   * the night's poster too.
   */
  async start(ctx: AuthContext, input: { correct: boolean }): Promise<OpeningStart> {
    const refuse = (refusal: ErkhetOpeningRefusal): OpeningStart => ({
      started: false,
      refusal,
      run: null,
    });
    const saved = await this.signIn.saved();
    if (saved.account === null) return refuse('NOT_CONFIGURED');
    try {
      const row = await inTransaction(this.db, async (tx) => {
        await this.closeInterrupted(tx);
        const [settings] = await tx.select().from(erkhetSettings).where(eq(erkhetSettings.id, 1));
        const openingDate = settings?.openingDate ?? ERKHET_OPENING_DEFAULT_DATE;
        await tx
          .update(erkhetSettings)
          .set({
            openingDate,
            ...(input.correct ? { openingCorrect: true, openingPoster: ctx.userId } : {}),
          })
          .where(eq(erkhetSettings.id, 1));
        const [created] = await tx
          .insert(erkhetOpeningRuns)
          .values({
            trigger: 'MANUAL',
            businessDay: businessDate(),
            activeSlot: 1,
            openingDate,
            correct: input.correct,
            startedBy: ctx.userId,
          })
          .returning();
        if (!created) throw new Error('run insert returned no row');
        if (input.correct) {
          await this.audit.record(tx, ctx, {
            action: 'POST',
            entity: 'erkhet_opening_runs',
            entityId: created.id,
            after: { openingDate, correct: true },
          });
        }
        await this.enqueue(tx, created.id);
        return created;
      });
      const names = await this.names.namesOf([ctx.userId]);
      return { started: true, refusal: null, run: toView(row, names) };
    } catch (error: unknown) {
      if (isOneActive(error)) return refuse('RUNNING');
      throw error;
    }
  }

  /**
   * The night's run: once a day, with a complete sign-in, the night's switch on and a day held (a
   * person started the tie-out once). It corrects as the settings say, posted as their poster.
   */
  async startNightly(actor: Actor): Promise<{ started: boolean; reason?: string; runId?: number }> {
    void actor;
    const saved = await this.signIn.saved();
    if (saved.account === null) return { started: false, reason: saved.failure };
    if (!saved.nightly) return { started: false, reason: 'SWITCHED_OFF' };
    const [settings] = await this.db.select().from(erkhetSettings).where(eq(erkhetSettings.id, 1));
    if (!settings?.openingDate) return { started: false, reason: 'NOT_STARTED_YET' };
    const openingDate = settings.openingDate;
    try {
      const row = await inTransaction(this.db, async (tx) => {
        await this.closeInterrupted(tx);
        const [created] = await tx
          .insert(erkhetOpeningRuns)
          .values({
            trigger: 'NIGHTLY',
            businessDay: businessDate(),
            activeSlot: 1,
            openingDate,
            correct: settings.openingCorrect && settings.openingPoster !== null,
            startedBy: settings.openingPoster,
          })
          .returning();
        if (!created) throw new Error('run insert returned no row');
        await this.enqueue(tx, created.id);
        return created;
      });
      return { started: true, runId: row.id };
    } catch (error: unknown) {
      if (isOneActive(error)) return { started: false, reason: 'RUNNING' };
      const database = databaseErrorOf(error);
      if (database?.code === '23505' && database.constraint === 'erkhet_opening_runs_nightly_day') {
        return { started: false, reason: 'ALREADY_TODAY' };
      }
      throw error;
    }
  }

  private async enqueue(tx: Tx, runId: number): Promise<void> {
    await this.jobs.enqueue(
      tx,
      'erkhet.opening',
      { runId },
      { singletonKey: `erkhet-opening-${runId}` },
    );
  }

  /** Closes a run that waited or ran past its time: its worker died with it. */
  private async closeInterrupted(tx: Tx): Promise<void> {
    await tx
      .update(erkhetOpeningRuns)
      .set({ status: 'FAILED', failure: 'INTERRUPTED', activeSlot: null, finishedAt: sql`now()` })
      .where(
        and(
          inArray(erkhetOpeningRuns.status, ACTIVE),
          sql`${erkhetOpeningRuns.createdAt} < now() - make_interval(mins => ${ERKHET_OPENING_LIMITS.staleMinutes})`,
        ),
      );
  }
}

function toView(row: RunRow, names: ReadonlyMap<number, string>): ErkhetOpeningRun {
  return {
    id: row.id,
    status: row.status,
    trigger: row.trigger,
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

function isOneActive(error: unknown): boolean {
  const database = databaseErrorOf(error);
  return database?.code === '23505' && database.constraint === 'erkhet_opening_runs_one_active';
}

function isInterrupted(row: RunRow): boolean {
  return (
    ACTIVE.includes(row.status) &&
    Date.now() - row.createdAt.getTime() > ERKHET_OPENING_LIMITS.staleMinutes * 60_000
  );
}
