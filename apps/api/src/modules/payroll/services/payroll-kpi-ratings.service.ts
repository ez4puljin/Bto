import type { Readable } from 'node:stream';
import { Inject, Injectable } from '@nestjs/common';
import mn from '@tugeel/shared/i18n/mn.json';
import {
  isRatedFrequency,
  KPI_RATING_LIMITS,
  KPI_RATING_OUTCOMES,
  type KpiCountedSpan,
  kpiCountedSpan,
  type KpiRatedFrequency,
  type KpiRatingOutcome,
  kpiRatingNeedsComment,
  type KpiRatingPeriod,
  kpiRatingPeriods,
  kpiRatingsScore,
  kpiTurnSpan,
  payrollMonthRange,
} from '@tugeel/shared/payroll';
import { addDays, addMonths, businessDate, businessDateTime, isIsoDate } from '@tugeel/shared/time';
import { and, asc, eq, gte, inArray, isNull, lte, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db, Tx } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { AppError, invalid } from '../../../common/errors/app-error';
import { stampedPhoto } from '../../../common/images/stamped-photo';
import { HrReportsService } from '../../hr';
import { type AuthContext, AuditService, StorageService, UserNamesService } from '../../identity';
import { assertMonth, lockMonth } from '../payroll-month';
import { assertPayroll, PAYROLL_MANAGE, PAYROLL_SCORE, PAYROLL_VIEW } from '../payroll.rights';
import type { MeasuredKpiScore, PayrollTurnDays } from '../kpi-measures';
import type { PositionKpiItem } from '../position-kpis';
import {
  type KpiRatingChange,
  payrollKpiRatingPhotos,
  payrollKpiRatings,
  payrollRuns,
} from '../schema';
import { employedIn, PayrollPeopleService, type PayrollPerson } from './payroll-people.service';
import { PayrollPositionKpisService } from './payroll-position-kpis.service';
import { PayrollSettingsService } from './payroll-settings.service';

const UPLOAD = 'payroll.rating_upload';
const PHOTO = 'payroll.rating_photo';

type RatingRow = typeof payrollKpiRatings.$inferSelect;

export interface KpiRatingPhotoView {
  id: number;
  /** Null once the picture is gone. */
  url: string | null;
  takenAt: Date;
}

export interface KpiRatingView {
  id: number;
  userId: number;
  itemKey: string;
  date: string;
  outcome: KpiRatingOutcome;
  comment: string | null;
  ratedByName: string | null;
  ratedAt: Date;
  photos: KpiRatingPhotoView[];
  /** Earlier states, oldest first: who had said what. */
  history: { outcome: KpiRatingOutcome; comment: string | null; byName: string | null; at: Date }[];
}

/** One employee's KPI item in one period: rated, or waiting to be. */
export interface KpiRatingEntry {
  userId: number;
  fullName: string;
  positionId: number;
  position: string;
  itemKey: string;
  itemName: string;
  frequency: KpiRatedFrequency;
  /** Who rates it; null when the card names no manager (HR rates it then). */
  evaluatorUserId: number | null;
  evaluatorName: string | null;
  /** The rating day: the day itself, or the Saturday closing the week that began on `from`. */
  date: string;
  from: string;
  /** The person punched in during the period (or is not tracked by the attendance system). */
  worked: boolean;
  /** Worked, its day has come and nobody rated it. */
  due: boolean;
  rating: KpiRatingView | null;
}

export interface KpiRatingsMonth {
  month: string;
  today: string;
  /** KPI results are counted from this day; the days before are earned whole. */
  kpiFrom: string | null;
  /** The month's payroll is approved: its ratings no longer change. */
  closed: boolean;
  /** Entries waiting for a rating. */
  pending: number;
  /** Newest period first. */
  entries: KpiRatingEntry[];
}

export interface KpiRatingInput {
  userId: number;
  itemKey: string;
  date: string;
  outcome: KpiRatingOutcome;
  comment?: string | null;
  photoIds?: readonly number[];
}

interface RatedItem {
  person: PayrollPerson & { positionId: number };
  item: PositionKpiItem & { frequency: KpiRatedFrequency };
  evaluatorUserId: number | null;
  /** The month's counted days of this person's employment. */
  span: KpiCountedSpan;
  periods: KpiRatingPeriod[];
}

type RatingsChanged = (
  ctx: AuthContext,
  month: string,
  userIds: readonly number[],
) => Promise<void>;

const entryKey = (userId: number, itemKey: string, date: string) => `${userId}:${itemKey}:${date}`;

/**
 * «KPI-ийн үнэлгээ» (ADR-0385). A position's KPI item a person scores daily, weekly or every two
 * weeks is rated period by period by its evaluator — the employee named on the item, or the direct
 * manager on the card — in the staff app or on the web. No permission is needed: being named is the
 * right; HR (`hr.payroll.manage`) may rate anyone's. The month's payroll takes the average.
 */
@Injectable()
export class PayrollKpiRatingsService {
  private ratingsChanged: RatingsChanged | null = null;

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly names: UserNamesService,
    private readonly storage: StorageService,
    private readonly reports: HrReportsService,
    private readonly people: PayrollPeopleService,
    private readonly positionKpis: PayrollPositionKpisService,
    private readonly settings: PayrollSettingsService,
  ) {}

  /** The runs service says how a month's open run takes new ratings (it knows this one already). */
  useRatingsChanged(run: RatingsChanged): void {
    this.ratingsChanged = run;
  }

  // ── reads ─────────────────────────────────────────────────────────────────

  /** Whether the caller rates anyone, and how many ratings wait for them (this month and the last). */
  async status(ctx: AuthContext): Promise<{ evaluator: boolean; pending: number }> {
    const month = businessDate().slice(0, 7);
    let evaluator = false;
    let pending = 0;
    for (const one of [addMonths(`${month}-01`, -1).slice(0, 7), month]) {
      const own = await this.ratedItems(one, (item) => item.evaluatorUserId === ctx.userId);
      if (own.length === 0) continue;
      evaluator = true;
      if (await this.isClosed(this.db, one)) continue;
      pending += (await this.entriesOf(own)).filter((entry) => entry.due).length;
    }
    return { evaluator, pending };
  }

  /** What the caller rates in a month. */
  async mine(ctx: AuthContext, month: string): Promise<KpiRatingsMonth> {
    assertMonth(month);
    return this.monthOf(
      month,
      await this.ratedItems(month, (item) => item.evaluatorUserId === ctx.userId),
    );
  }

  /** Every rating of a month, whoever gives it (HR and the scorers). */
  async all(ctx: AuthContext, month: string): Promise<KpiRatingsMonth> {
    assertPayroll(ctx, PAYROLL_VIEW, PAYROLL_SCORE, PAYROLL_MANAGE);
    assertMonth(month);
    return this.monthOf(month, await this.ratedItems(month));
  }

  /** The caller's own ratings of a month as the evaluators gave them: only the given ones. */
  async received(ctx: AuthContext, month: string): Promise<KpiRatingEntry[]> {
    assertMonth(month);
    const own = await this.ratedItems(month, (item) => item.person.userId === ctx.userId);
    return (await this.entriesOf(own)).filter((entry) => entry.rating !== null);
  }

  /**
   * The month's score of every rated item, by employee and item key: the average of its ratings
   * over the counted days, blended with the days before KPI results were counted.
   */
  async scoresOf(month: string): Promise<Map<number, Map<string, MeasuredKpiScore>>> {
    return this.scoresFrom(await this.ratedItems(month));
  }

  /** The same for the days of one person's turn (ADR-0402): the ratings whose day falls inside. */
  async scoresOfTurn(turn: PayrollTurnDays): Promise<ReadonlyMap<string, MeasuredKpiScore>> {
    const kpiFrom = await this.settings.kpiFrom();
    const items = await this.ratedItemsIn(
      turn,
      () => kpiTurnSpan(turn.from, turn.to, kpiFrom),
      ({ person }) => person.userId === turn.userId,
    );
    return (await this.scoresFrom(items)).get(turn.userId) ?? new Map<string, MeasuredKpiScore>();
  }

  private async scoresFrom(
    items: readonly RatedItem[],
  ): Promise<Map<number, Map<string, MeasuredKpiScore>>> {
    const entries = await this.entriesOf(items);
    const scores = new Map<number, Map<string, MeasuredKpiScore>>();
    const today = businessDate();
    for (const { person, item, span, periods } of items) {
      const own = entries.filter(
        (entry) => entry.userId === person.userId && entry.itemKey === item.key,
      );
      const result = kpiRatingsScore(span, {
        outcomes: own.flatMap((entry) => (entry.rating ? [entry.rating.outcome] : [])),
        missing: own.filter((entry) => entry.due).length,
        periods: periods.length,
        upcoming: periods.filter((period) => period.date > today).length,
      });
      const mine = scores.get(person.userId) ?? new Map<string, MeasuredKpiScore>();
      mine.set(item.key, result);
      scores.set(person.userId, mine);
    }
    return scores;
  }

  // ── writes ────────────────────────────────────────────────────────────────

  /**
   * Saves ratings, each replacing the earlier one of its period and keeping it in the history. Only
   * the item's evaluator or HR, never about oneself, for a period that has come, in a month whose
   * payroll is not approved. «Дунд» and «Муу» need a comment.
   */
  async save(ctx: AuthContext, inputs: readonly KpiRatingInput[]): Promise<KpiRatingView[]> {
    if (inputs.length === 0) throw invalid('ratings', 'arrayNotEmpty', 'at least one rating');
    if (inputs.length > KPI_RATING_LIMITS.maxBatch) {
      throw invalid('ratings', 'arrayMaxSize', `at most ${KPI_RATING_LIMITS.maxBatch} ratings`);
    }
    const today = businessDate();
    const wanted = inputs.map((input, index) => {
      const at = `ratings[${index}]`;
      if (!isIsoDate(input.date)) throw invalid(`${at}.date`, 'isDate', 'YYYY-MM-DD');
      if (input.date > today) throw invalid(`${at}.date`, 'notFuture', 'its day has not come yet');
      if (!KPI_RATING_OUTCOMES.includes(input.outcome)) {
        throw invalid(`${at}.outcome`, 'isIn', KPI_RATING_OUTCOMES.join(', '));
      }
      const comment = input.comment?.trim() || null;
      if (comment !== null && [...comment].length > KPI_RATING_LIMITS.maxComment) {
        throw invalid(`${at}.comment`, 'maxLength', `at most ${KPI_RATING_LIMITS.maxComment}`);
      }
      if (comment === null && kpiRatingNeedsComment(input.outcome)) {
        throw invalid(`${at}.comment`, 'isNotEmpty', 'say why the rating is not good');
      }
      return { ...input, at, comment, photoIds: [...new Set(input.photoIds ?? [])] };
    });
    const keys = wanted.map((entry) => entryKey(entry.userId, entry.itemKey, entry.date));
    if (new Set(keys).size !== keys.length) {
      throw invalid('ratings', 'unique', 'a period is rated once in a request');
    }
    const months = [...new Set(wanted.map((entry) => entry.date.slice(0, 7)))].sort();
    const known = new Map<string, RatedItem>();
    for (const month of months) {
      for (const item of await this.ratedItems(month)) {
        for (const period of item.periods) {
          known.set(entryKey(item.person.userId, item.item.key, period.date), item);
        }
      }
    }
    const checked = wanted.map((entry) => {
      const found = known.get(entryKey(entry.userId, entry.itemKey, entry.date));
      if (!found) {
        throw invalid(`${entry.at}.itemKey`, 'exists', 'this person has no such rating that day');
      }
      const allowed = found.evaluatorUserId === ctx.userId || ctx.permissions.has(PAYROLL_MANAGE);
      if (!allowed || entry.userId === ctx.userId) {
        throw new AppError('FORBIDDEN', 'not the evaluator of this KPI item', {
          reason: 'EVALUATOR',
        });
      }
      return { ...entry, found };
    });
    // The month's approval closes the ratings of the people it paid; a turn's closes its own days.
    const offRun = await this.positionKpis.offRunPositions();
    const byMonth = new Set(
      checked
        .filter((entry) => !offRun.has(entry.found.person.positionId))
        .map((entry) => entry.date.slice(0, 7)),
    );
    const ids = await inTransaction(this.db, async (tx) => {
      for (const month of months) {
        await lockMonth(tx, month);
        if (byMonth.has(month) && (await this.isClosed(tx, month))) {
          throw new AppError('DOC_STATE_INVALID', `the payroll of ${month} is approved`, {
            status: 'APPROVED',
            month,
          });
        }
      }
      await this.assertTurnsOpen(tx, checked);
      const saved: number[] = [];
      for (const entry of checked) saved.push(await this.saveOneInTx(tx, ctx, entry));
      return saved;
    });
    for (const month of months) {
      const userIds = checked
        .filter((entry) => entry.date.startsWith(month))
        .map((entry) => entry.userId);
      await this.ratingsChanged?.(ctx, month, [...new Set(userIds)]);
    }
    const rows = await this.db
      .select()
      .from(payrollKpiRatings)
      .where(inArray(payrollKpiRatings.id, ids))
      .orderBy(asc(payrollKpiRatings.id));
    return this.views(rows);
  }

  /** A photo for a rating about to be saved: stamped with the server's clock and who took it. */
  async addPhoto(ctx: AuthContext, fileId: number): Promise<KpiRatingPhotoView> {
    const upload = await this.storage.openUploaded(fileId, UPLOAD);
    if (upload.file.ownerId !== ctx.userId) {
      throw new AppError('FORBIDDEN', 'the upload is another user’s', { reason: 'OWNER' });
    }
    const raw = await readAll(upload.body);
    const takenAt = new Date();
    const who = (await this.names.namesOf([ctx.userId])).get(ctx.userId) ?? '';
    const [day, time] = businessDateTime(takenAt).split(' ');
    let stamped: Buffer;
    try {
      stamped = await stampedPhoto(
        raw,
        { title: `${day}  ${time}`, caption: `${mn.payroll.ratings.photoLabel} · ${who}` },
        KPI_RATING_LIMITS.photoSide,
      );
    } catch {
      throw new AppError('UNSUPPORTED_MEDIA_TYPE', 'the photo could not be read');
    }
    const kept = await this.storage.ingest({
      kind: PHOTO,
      contentType: 'image/jpeg',
      bytes: stamped,
      ownerId: ctx.userId,
    });
    const id = await inTransaction(this.db, async (tx) => {
      await this.storage.confirm(tx, kept.id, PHOTO);
      await this.storage.markDeleted(tx, upload.file.id);
      const [row] = await tx
        .insert(payrollKpiRatingPhotos)
        .values({ fileId: kept.id, takenBy: ctx.userId, takenAt })
        .returning({ id: payrollKpiRatingPhotos.id });
      if (!row) throw new Error('rating photo insert returned no row');
      return row.id;
    });
    const urls = await this.storage.publicUrls([kept.id]);
    return { id, url: urls.get(kept.id) ?? null, takenAt };
  }

  // ── inside ────────────────────────────────────────────────────────────────

  private async saveOneInTx(
    tx: Tx,
    ctx: AuthContext,
    entry: KpiRatingInput & {
      at: string;
      comment: string | null;
      photoIds: number[];
      found: RatedItem;
    },
  ): Promise<number> {
    const { found } = entry;
    const [before] = await tx
      .select()
      .from(payrollKpiRatings)
      .where(
        and(
          eq(payrollKpiRatings.userId, entry.userId),
          eq(payrollKpiRatings.itemKey, entry.itemKey),
          eq(payrollKpiRatings.periodDate, entry.date),
        ),
      )
      .for('update');
    let id: number;
    if (!before) {
      const [row] = await tx
        .insert(payrollKpiRatings)
        .values({
          userId: entry.userId,
          positionId: found.person.positionId,
          itemKey: entry.itemKey,
          itemName: found.item.name,
          frequency: found.item.frequency,
          periodDate: entry.date,
          outcome: entry.outcome,
          comment: entry.comment,
          ratedBy: ctx.userId,
        })
        .returning({ id: payrollKpiRatings.id });
      if (!row) throw new Error('rating insert returned no row');
      id = row.id;
    } else {
      id = before.id;
      const same = before.outcome === entry.outcome && before.comment === entry.comment;
      if (same && entry.photoIds.length === 0) return id;
      if (!same) {
        const change: KpiRatingChange = {
          outcome: before.outcome,
          comment: before.comment,
          by: before.ratedBy,
          at: before.ratedAt.toISOString(),
        };
        await tx
          .update(payrollKpiRatings)
          .set({
            outcome: entry.outcome,
            comment: entry.comment,
            ratedBy: ctx.userId,
            ratedAt: sql`now()`,
            history: [...before.history, change],
          })
          .where(eq(payrollKpiRatings.id, id));
      }
    }
    if (entry.photoIds.length > 0) {
      const attached = await tx
        .update(payrollKpiRatingPhotos)
        .set({ ratingId: id })
        .where(
          and(
            inArray(payrollKpiRatingPhotos.id, entry.photoIds),
            eq(payrollKpiRatingPhotos.takenBy, ctx.userId),
            isNull(payrollKpiRatingPhotos.ratingId),
          ),
        )
        .returning({ id: payrollKpiRatingPhotos.id });
      if (attached.length !== entry.photoIds.length) {
        throw invalid(`${entry.at}.photoIds`, 'own', 'a photo that is not this rating’s to take');
      }
      const [count] = await tx
        .select({ value: sql<number>`count(*)::int` })
        .from(payrollKpiRatingPhotos)
        .where(eq(payrollKpiRatingPhotos.ratingId, id));
      if ((count?.value ?? 0) > KPI_RATING_LIMITS.maxPhotos) {
        throw invalid(
          `${entry.at}.photoIds`,
          'arrayMaxSize',
          `at most ${KPI_RATING_LIMITS.maxPhotos} photos`,
        );
      }
    }
    await this.audit.record(tx, ctx, {
      action: before ? 'UPDATE' : 'CREATE',
      entity: 'payroll_kpi_rating',
      entityId: id,
      before: before ? { outcome: before.outcome, comment: before.comment } : undefined,
      after: {
        userId: entry.userId,
        itemKey: entry.itemKey,
        itemName: found.item.name,
        date: entry.date,
        outcome: entry.outcome,
        comment: entry.comment,
        photos: entry.photoIds.length,
      },
    });
    return id;
  }

  private async isClosed(executor: Db | Tx, month: string): Promise<boolean> {
    const [run] = await executor
      .select({ status: payrollRuns.status })
      .from(payrollRuns)
      .where(and(eq(payrollRuns.kind, 'MONTH'), eq(payrollRuns.month, month)));
    return run?.status === 'APPROVED';
  }

  /** A day inside an approved turn of the person is paid already (ADR-0402). */
  private async assertTurnsOpen(
    tx: Tx,
    entries: readonly Pick<KpiRatingInput, 'userId' | 'date'>[],
  ): Promise<void> {
    const turns = await tx
      .select({
        userId: payrollRuns.turnUserId,
        from: payrollRuns.turnFrom,
        to: payrollRuns.turnTo,
      })
      .from(payrollRuns)
      .where(
        and(
          eq(payrollRuns.kind, 'TURN'),
          eq(payrollRuns.status, 'APPROVED'),
          inArray(payrollRuns.turnUserId, [...new Set(entries.map((entry) => entry.userId))]),
        ),
      );
    for (const { userId, date } of entries) {
      const paid = turns.some(
        (turn) => turn.userId === userId && turn.from! <= date && date <= turn.to!,
      );
      if (paid) {
        throw new AppError('DOC_STATE_INVALID', `the turn holding ${date} is approved`, {
          status: 'APPROVED',
          month: date.slice(0, 7),
        });
      }
    }
  }

  /** The people of a month whose position has an item rated by period, with those periods. */
  private async ratedItems(
    month: string,
    keep: (item: Omit<RatedItem, 'span' | 'periods'>) => boolean = () => true,
  ): Promise<RatedItem[]> {
    const kpiFrom = await this.settings.kpiFrom();
    return this.ratedItemsIn(
      payrollMonthRange(month),
      (person) => kpiCountedSpan(month, kpiFrom, { from: person.employedOn, to: person.leftOn }),
      keep,
    );
  }

  private async ratedItemsIn(
    range: { from: string; to: string },
    spanOf: (person: PayrollPerson) => KpiCountedSpan,
    keep: (item: Omit<RatedItem, 'span' | 'periods'>) => boolean,
  ): Promise<RatedItem[]> {
    const [kpis, people] = await Promise.all([
      this.positionKpis.itemsByPosition(this.db),
      this.people.all(),
    ]);
    const result: RatedItem[] = [];
    for (const person of people) {
      if (person.positionId === null || !employedIn(person, range.from, range.to)) continue;
      const span = spanOf(person);
      for (const item of kpis.get(person.positionId) ?? []) {
        if (item.source !== 'MANUAL' || !isRatedFrequency(item.frequency)) continue;
        const named =
          item.evaluatorKind === 'MANAGER' ? person.managerUserId : item.evaluatorUserId;
        const own = {
          person: { ...person, positionId: person.positionId },
          item: { ...item, frequency: item.frequency },
          // Nobody rates themselves: HR does it then.
          evaluatorUserId: named === person.userId ? null : named,
        };
        if (!keep(own)) continue;
        result.push({
          ...own,
          span,
          periods: periodsOf(span, range.to, item.frequency, person.leftOn),
        });
      }
    }
    return result;
  }

  private async monthOf(month: string, items: readonly RatedItem[]): Promise<KpiRatingsMonth> {
    const [entries, kpiFrom, closed] = await Promise.all([
      this.entriesOf(items),
      this.settings.kpiFrom(),
      this.isClosed(this.db, month),
    ]);
    return {
      month,
      today: businessDate(),
      kpiFrom,
      closed,
      pending: closed ? 0 : entries.filter((entry) => entry.due).length,
      entries,
    };
  }

  /** The entries of the items' periods that have come, newest first, then by item and name. */
  private async entriesOf(items: readonly RatedItem[]): Promise<KpiRatingEntry[]> {
    const today = businessDate();
    const due = items.map((item) => ({
      ...item,
      periods: item.periods.filter((period) => period.date <= today),
    }));
    const all = due.flatMap((item) => item.periods);
    if (all.length === 0) return [];
    const from = all.reduce((least, one) => (one.from < least ? one.from : least), today);
    const first = all.reduce((least, one) => (one.date < least ? one.date : least), today);
    const last = all.reduce((most, one) => (one.date > most ? one.date : most), first);
    const userIds = [...new Set(due.map((item) => item.person.userId))];
    const [report, rows] = await Promise.all([
      this.reports.days({ from, to: last }),
      this.db
        .select()
        .from(payrollKpiRatings)
        .where(
          and(
            inArray(payrollKpiRatings.userId, userIds),
            gte(payrollKpiRatings.periodDate, first),
            lte(payrollKpiRatings.periodDate, last),
          ),
        ),
    ]);
    const punched = new Map<number, Set<string>>();
    for (const row of report.rows) {
      if (row.firstIn === null) continue;
      const days = punched.get(row.userId) ?? new Set<string>();
      days.add(row.date);
      punched.set(row.userId, days);
    }
    const views = await this.views(rows);
    const byKey = new Map(
      views.map((view) => [entryKey(view.userId, view.itemKey, view.date), view]),
    );
    const evaluators = await this.names.namesOf(
      due.flatMap((item) => (item.evaluatorUserId === null ? [] : [item.evaluatorUserId])),
    );
    const entries = due.flatMap(({ person, item, evaluatorUserId, periods }) =>
      periods.map((period): KpiRatingEntry => {
        const rating = byKey.get(entryKey(person.userId, item.key, period.date)) ?? null;
        const worked =
          !person.tracked || workedIn(punched.get(person.userId), period.from, period.date);
        return {
          userId: person.userId,
          fullName: person.fullName,
          positionId: person.positionId,
          position: person.position ?? '',
          itemKey: item.key,
          itemName: item.name,
          frequency: item.frequency,
          evaluatorUserId,
          evaluatorName:
            evaluatorUserId === null ? null : (evaluators.get(evaluatorUserId) ?? null),
          date: period.date,
          from: period.from,
          worked,
          due: worked && rating === null,
          rating,
        };
      }),
    );
    return entries.sort(
      (a, b) =>
        b.date.localeCompare(a.date) ||
        a.itemName.localeCompare(b.itemName, 'mn') ||
        a.fullName.localeCompare(b.fullName, 'mn') ||
        a.userId - b.userId,
    );
  }

  private async views(rows: readonly RatingRow[]): Promise<KpiRatingView[]> {
    if (rows.length === 0) return [];
    const photos = await this.db
      .select()
      .from(payrollKpiRatingPhotos)
      .where(
        inArray(
          payrollKpiRatingPhotos.ratingId,
          rows.map((row) => row.id),
        ),
      )
      .orderBy(asc(payrollKpiRatingPhotos.id));
    const [urls, names] = await Promise.all([
      this.storage.publicUrls(photos.map((photo) => photo.fileId)),
      this.names.namesOf(
        rows.flatMap((row) => [row.ratedBy, ...row.history.map((change) => change.by)]),
      ),
    ]);
    return rows.map((row) => ({
      id: row.id,
      userId: row.userId,
      itemKey: row.itemKey,
      date: row.periodDate,
      outcome: row.outcome,
      comment: row.comment,
      ratedByName: names.get(row.ratedBy) ?? null,
      ratedAt: row.ratedAt,
      photos: photos
        .filter((photo) => photo.ratingId === row.id)
        .map((photo) => ({
          id: photo.id,
          url: urls.get(photo.fileId) ?? null,
          takenAt: photo.takenAt,
        })),
      history: row.history.map((change) => ({
        outcome: change.outcome,
        comment: change.comment,
        byName: names.get(change.by) ?? null,
        at: new Date(change.at),
      })),
    }));
  }
}

/** The rating days of the counted part of a month inside the person's employment. */
function periodsOf(
  span: KpiCountedSpan,
  monthEnd: string,
  frequency: KpiRatedFrequency,
  leftOn: string | null,
): KpiRatingPeriod[] {
  if (span.from === null) return [];
  // One who left in the middle of a week is still rated for it on the Saturday that closes it.
  return kpiRatingPeriods(frequency, span.from, monthEnd).filter(
    (period) => leftOn === null || period.from <= leftOn,
  );
}

function workedIn(days: ReadonlySet<string> | undefined, from: string, to: string): boolean {
  if (!days) return false;
  for (let date = from; date <= to; date = addDays(date, 1)) if (days.has(date)) return true;
  return false;
}

async function readAll(body: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of body) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array));
  }
  return Buffer.concat(chunks);
}
