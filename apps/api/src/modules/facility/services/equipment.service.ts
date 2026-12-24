import { Inject, Injectable } from '@nestjs/common';
import {
  FACILITY_EQUIPMENT_LATE_DAYS,
  type FacilityEquipmentState,
  type FacilityEquipmentStatus,
  facilityWeekOf,
} from '@tugeel/shared';
import type { Permission } from '@tugeel/shared/auth';
import { kpiRatingPeriods } from '@tugeel/shared/payroll';
import { addDays, businessDate, daysInMonth } from '@tugeel/shared/time';
import { and, asc, between, desc, eq, inArray, min, ne, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db, Tx } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { AppError, invalid, notFound } from '../../../common/errors/app-error';
import {
  AuditService,
  type AuthContext,
  PermissionHoldersService,
  StorageService,
  UserNamesService,
} from '../../identity';
import {
  facilityEquipmentAnswers,
  facilityEquipmentChecks,
  facilityEquipmentItems,
  facilityPhotos,
} from '../schema';

const CHECK: Permission = 'facility.equipment.check';
/** The operator looks back at this many of their own checks. */
const MY_CHECKS = 12;

type ItemRow = typeof facilityEquipmentItems.$inferSelect;
type CheckRow = typeof facilityEquipmentChecks.$inferSelect;

export interface EquipmentItemView {
  id: number;
  name: string;
  sortOrder: number;
  active: boolean;
}

export interface EquipmentAnswerView {
  itemId: number;
  itemName: string;
  state: FacilityEquipmentState;
  note: string | null;
  photoId: number | null;
  /** Null without a photo, or once it was removed after its days. */
  photoUrl: string | null;
}

export interface EquipmentCheckView {
  id: number;
  /** The Saturday closing the week, and the Sunday it began. */
  weekDate: string;
  weekFrom: string;
  userId: number;
  userName: string;
  status: FacilityEquipmentStatus;
  note: string | null;
  sentAt: Date;
  decidedAt: Date | null;
  decidedByName: string | null;
  decisionNote: string | null;
  faulty: number;
  answers: EquipmentAnswerView[];
}

export interface EquipmentMineView {
  today: string;
  /** This week: its Saturday and its Sunday. */
  weekDate: string;
  weekFrom: string;
  items: EquipmentItemView[];
  /** The week being filled: a returned one still open, else this week. */
  open: { weekDate: string; weekFrom: string; check: EquipmentCheckView | null } | null;
  /** The person's own checks, newest first. */
  checks: EquipmentCheckView[];
}

export interface EquipmentMonthView {
  month: string;
  today: string;
  weeks: { weekDate: string; weekFrom: string }[];
  /** Whoever answers for the check: the holders of its right, and who sent one that month. */
  people: { id: number; fullName: string }[];
  checks: EquipmentCheckView[];
}

export interface EquipmentAnswerInput {
  itemId: number;
  state: FacilityEquipmentState;
  note: string | null | undefined;
  photoId: number | null | undefined;
}

/** One person's week for the KPI. */
export interface EquipmentWeek {
  userId: number;
  weekDate: string;
  status: FacilityEquipmentStatus;
}

const toItem = (row: ItemRow): EquipmentItemView => ({
  id: row.id,
  name: row.name,
  sortOrder: row.sortOrder,
  active: row.active,
});

const weekFrom = (weekDate: string): string => addDays(weekDate, -6);
const trimmed = (text: string | null | undefined): string | null => text?.trim() || null;
const wrongState = (status: FacilityEquipmentStatus, message: string): AppError =>
  new AppError('DOC_STATE_INVALID', message, { status });

/**
 * «Тоног төхөөрөмжийн шалгалт» (ADR-0393): the camera operator says once a week, on any day of it,
 * whether each piece of the store's equipment works, with a note and a photo where it does not; the
 * floor organiser confirms the check or sends it back. The confirmed weeks are the operator's KPI.
 */
@Injectable()
export class EquipmentService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly holders: PermissionHoldersService,
    private readonly names: UserNamesService,
    private readonly storage: StorageService,
  ) {}

  async items(includeArchived: boolean, executor: Db | Tx = this.db): Promise<EquipmentItemView[]> {
    const rows = await executor
      .select()
      .from(facilityEquipmentItems)
      .where(includeArchived ? undefined : eq(facilityEquipmentItems.active, true))
      .orderBy(asc(facilityEquipmentItems.sortOrder), asc(facilityEquipmentItems.id));
    return rows.map(toItem);
  }

  async saveItem(
    ctx: AuthContext,
    id: number | null,
    input: { name: string; sortOrder: number; active: boolean },
  ): Promise<EquipmentItemView> {
    const values = { name: input.name.trim(), sortOrder: input.sortOrder, active: input.active };
    return inTransaction(this.db, async (tx) => {
      let before: ItemRow | undefined;
      let row: ItemRow | undefined;
      if (id === null) {
        [row] = await tx.insert(facilityEquipmentItems).values(values).returning();
      } else {
        [before] = await tx
          .select()
          .from(facilityEquipmentItems)
          .where(eq(facilityEquipmentItems.id, id))
          .for('update');
        if (!before) throw notFound('facility_equipment_item', id);
        [row] = await tx
          .update(facilityEquipmentItems)
          .set({ ...values, updatedAt: sql`now()` })
          .where(eq(facilityEquipmentItems.id, id))
          .returning();
      }
      if (!row) throw new Error('facility equipment item write returned no row');
      await this.audit.record(tx, ctx, {
        action: id === null ? 'CREATE' : 'UPDATE',
        entity: 'facility_equipment_items',
        entityId: row.id,
        before: before ? toItem(before) : null,
        after: toItem(row),
      });
      return toItem(row);
    });
  }

  /** The operator's own sheet: what is to be filled now and what was sent before. */
  async mine(ctx: AuthContext): Promise<EquipmentMineView> {
    const today = businessDate();
    const weekDate = facilityWeekOf(today);
    const [items, rows] = await Promise.all([
      this.items(false),
      this.db
        .select()
        .from(facilityEquipmentChecks)
        .where(eq(facilityEquipmentChecks.userId, ctx.userId))
        .orderBy(desc(facilityEquipmentChecks.weekDate))
        .limit(MY_CHECKS),
    ]);
    const checks = await this.views(rows);
    const returned = checks.find(
      (one) => one.status === 'RETURNED' && one.weekDate < weekDate && mayResend(one, today),
    );
    const current = checks.find((one) => one.weekDate === weekDate) ?? null;
    const open = returned
      ? { weekDate: returned.weekDate, weekFrom: returned.weekFrom, check: returned }
      : current?.status === 'CONFIRMED'
        ? null
        : { weekDate, weekFrom: weekFrom(weekDate), check: current };
    return { today, weekDate, weekFrom: weekFrom(weekDate), items, open, checks };
  }

  /**
   * The check of a week: this one's, or an earlier one the organiser sent back. Every active piece
   * is answered, a faulty one with what is wrong. Sent again before it is confirmed it replaces
   * itself.
   */
  async send(
    ctx: AuthContext,
    input: {
      weekDate: string;
      answers: readonly EquipmentAnswerInput[];
      note: string | null | undefined;
    },
  ): Promise<EquipmentCheckView> {
    const today = businessDate();
    const answers = input.answers.map((answer, index) => {
      const note = trimmed(answer.note);
      if (answer.state === 'FAULTY' && note === null) {
        throw invalid(`answers.${index}.note`, 'required', 'what is wrong with it');
      }
      return { itemId: answer.itemId, state: answer.state, note, photoId: answer.photoId ?? null };
    });
    const given = new Set(answers.map((answer) => answer.itemId));
    if (given.size !== answers.length) throw invalid('answers', 'unique', 'a piece answered twice');
    const photoIds = answers.flatMap(({ photoId }) => (photoId === null ? [] : [photoId]));
    if (new Set(photoIds).size !== photoIds.length) {
      throw invalid('answers', 'photo', 'one photo on two pieces');
    }

    const id = await inTransaction(this.db, async (tx) => {
      const items = await this.items(false, tx);
      for (const item of items) {
        if (!given.has(item.id)) {
          throw invalid('answers', 'complete', `item ${item.id} is not answered`);
        }
      }
      for (const itemId of given) {
        if (!items.some((item) => item.id === itemId)) {
          throw notFound('facility_equipment_item', itemId);
        }
      }
      const [old] = await tx
        .select()
        .from(facilityEquipmentChecks)
        .where(
          and(
            eq(facilityEquipmentChecks.weekDate, input.weekDate),
            eq(facilityEquipmentChecks.userId, ctx.userId),
          ),
        )
        .for('update');
      if (old?.status === 'CONFIRMED') {
        throw wrongState('CONFIRMED', 'the week’s check is confirmed already');
      }
      const thisWeek = input.weekDate === facilityWeekOf(today);
      if (!thisWeek && !(old?.status === 'RETURNED' && mayResend(old, today))) {
        throw invalid('weekDate', 'week', 'only this week’s check, or one sent back lately');
      }
      await this.assertPhotos(tx, ctx, photoIds, old?.id ?? null);
      const before = old ? { ...old, answers: await answersOf(tx, old.id) } : null;
      const values = {
        status: 'SENT' as const,
        note: trimmed(input.note),
        decidedAt: null,
        decidedBy: null,
        decisionNote: null,
      };
      let row: CheckRow | undefined;
      if (old) {
        await tx
          .delete(facilityEquipmentAnswers)
          .where(eq(facilityEquipmentAnswers.checkId, old.id));
        [row] = await tx
          .update(facilityEquipmentChecks)
          .set({ ...values, sentAt: sql`now()` })
          .where(eq(facilityEquipmentChecks.id, old.id))
          .returning();
      } else {
        // Two phones at once: the second finds the first one's row and fails on the unique week.
        [row] = await tx
          .insert(facilityEquipmentChecks)
          .values({ weekDate: input.weekDate, userId: ctx.userId, ...values })
          .onConflictDoNothing()
          .returning();
        if (!row) throw wrongState('SENT', 'the week’s check was sent a moment ago');
      }
      if (!row) throw new Error('facility equipment check write returned no row');
      const checkId = row.id;
      await tx
        .insert(facilityEquipmentAnswers)
        .values(answers.map((answer) => ({ checkId, ...answer })));
      await this.audit.record(tx, ctx, {
        action: old ? 'UPDATE' : 'CREATE',
        entity: 'facility_equipment_checks',
        entityId: checkId,
        before,
        after: { ...row, answers },
      });
      return checkId;
    });
    return this.check(id);
  }

  /** The caller's own pictures of equipment, on no other check. */
  private async assertPhotos(
    tx: Tx,
    ctx: AuthContext,
    photoIds: readonly number[],
    checkId: number | null,
  ): Promise<void> {
    if (photoIds.length === 0) return;
    const own = await tx
      .select({ id: facilityPhotos.id })
      .from(facilityPhotos)
      .where(
        and(
          inArray(facilityPhotos.id, [...photoIds]),
          eq(facilityPhotos.kind, 'EQUIPMENT'),
          eq(facilityPhotos.takenBy, ctx.userId),
        ),
      );
    const taken = await tx
      .select({ id: facilityEquipmentAnswers.photoId })
      .from(facilityEquipmentAnswers)
      .where(
        and(
          inArray(facilityEquipmentAnswers.photoId, [...photoIds]),
          checkId === null ? undefined : ne(facilityEquipmentAnswers.checkId, checkId),
        ),
      );
    if (own.length !== photoIds.length || taken.length > 0) {
      throw invalid('answers', 'photo', 'a photo that is not this check’s to take');
    }
  }

  /**
   * A month's checks for the organiser: the weeks its Saturdays close, by person. The weeks that
   * ended before there was anything to check are left out: nobody missed them.
   */
  async month(asked?: string): Promise<EquipmentMonthView> {
    const today = businessDate();
    const month = asked ?? facilityWeekOf(today).slice(0, 7);
    const from = `${month}-01`;
    const to = `${month}-${String(daysInMonth(month)).padStart(2, '0')}`;
    const rows = await this.db
      .select()
      .from(facilityEquipmentChecks)
      .where(between(facilityEquipmentChecks.weekDate, from, to))
      .orderBy(asc(facilityEquipmentChecks.weekDate), asc(facilityEquipmentChecks.userId));
    const ids = [
      ...new Set([
        ...(await this.holders.activeHolders(CHECK, { excludeAdminOnly: true })),
        ...rows.map((row) => row.userId),
      ]),
    ];
    const [names, [first]] = await Promise.all([
      this.names.namesOf(ids),
      this.db.select({ at: min(facilityEquipmentItems.createdAt) }).from(facilityEquipmentItems),
    ]);
    const since = first?.at ? businessDate(first.at) : today;
    const sent = new Set(rows.map((row) => row.weekDate));
    return {
      month,
      today,
      weeks: kpiRatingPeriods('WEEKLY', from, to)
        .filter((week) => week.date >= since || sent.has(week.date))
        .map((week) => ({ weekDate: week.date, weekFrom: week.from })),
      people: ids
        .map((id) => ({ id, fullName: names.get(id) ?? '' }))
        .sort((a, b) => a.fullName.localeCompare(b.fullName, 'mn')),
      checks: await this.views(rows),
    };
  }

  async check(id: number): Promise<EquipmentCheckView> {
    const rows = await this.db
      .select()
      .from(facilityEquipmentChecks)
      .where(eq(facilityEquipmentChecks.id, id));
    const [view] = await this.views(rows);
    if (!view) throw notFound('facility_equipment_check', id);
    return view;
  }

  /** «Баталгаажуулах» or «Буцаах» with the reason; a decision may be changed later. */
  async decide(
    ctx: AuthContext,
    id: number,
    input: { status: 'CONFIRMED' | 'RETURNED'; note: string | null | undefined },
  ): Promise<EquipmentCheckView> {
    const decisionNote = trimmed(input.note);
    if (input.status === 'RETURNED' && decisionNote === null) {
      throw invalid('note', 'required', 'why it is sent back');
    }
    await inTransaction(this.db, async (tx) => {
      const [old] = await tx
        .select()
        .from(facilityEquipmentChecks)
        .where(eq(facilityEquipmentChecks.id, id))
        .for('update');
      if (!old) throw notFound('facility_equipment_check', id);
      if (old.userId === ctx.userId) {
        throw new AppError('FORBIDDEN', 'one does not confirm one’s own check', { reason: 'SELF' });
      }
      if (old.status === input.status && old.decisionNote === decisionNote) return;
      const [row] = await tx
        .update(facilityEquipmentChecks)
        .set({
          status: input.status,
          decidedAt: sql`now()`,
          decidedBy: ctx.userId,
          decisionNote,
        })
        .where(eq(facilityEquipmentChecks.id, id))
        .returning();
      await this.audit.record(tx, ctx, {
        action: input.status === 'CONFIRMED' ? 'CONFIRM' : 'RETURN',
        entity: 'facility_equipment_checks',
        entityId: id,
        before: old,
        after: row,
      });
    });
    return this.check(id);
  }

  /** What the staff app reminds of: the operator's own check, the checks waiting for a decision. */
  async status(ctx: AuthContext): Promise<{ due: boolean; toDecide: number }> {
    const mine = ctx.permissions.has(CHECK) ? await this.mine(ctx) : null;
    const open = mine?.open;
    let toDecide = 0;
    if (ctx.permissions.has('facility.checks.record')) {
      const [waiting] = await this.db
        .select({ count: sql<number>`count(*)::int` })
        .from(facilityEquipmentChecks)
        .where(
          and(
            eq(facilityEquipmentChecks.status, 'SENT'),
            ne(facilityEquipmentChecks.userId, ctx.userId),
          ),
        );
      toDecide = waiting?.count ?? 0;
    }
    return { due: open != null && open.check?.status !== 'SENT', toDecide };
  }

  /** Every check whose week closes in the days, for the KPI (ADR-0393). */
  async weeks(range: { from: string; to: string }): Promise<EquipmentWeek[]> {
    if (range.from > range.to) return [];
    return this.db
      .select({
        userId: facilityEquipmentChecks.userId,
        weekDate: facilityEquipmentChecks.weekDate,
        status: facilityEquipmentChecks.status,
      })
      .from(facilityEquipmentChecks)
      .where(between(facilityEquipmentChecks.weekDate, range.from, range.to));
  }

  private async views(rows: readonly CheckRow[]): Promise<EquipmentCheckView[]> {
    if (rows.length === 0) return [];
    const ids = rows.map((row) => row.id);
    const [answers, names] = await Promise.all([
      this.db
        .select({
          checkId: facilityEquipmentAnswers.checkId,
          itemId: facilityEquipmentAnswers.itemId,
          itemName: facilityEquipmentItems.name,
          state: facilityEquipmentAnswers.state,
          note: facilityEquipmentAnswers.note,
          photoId: facilityEquipmentAnswers.photoId,
          fileId: facilityPhotos.fileId,
          purgedAt: facilityPhotos.purgedAt,
        })
        .from(facilityEquipmentAnswers)
        .innerJoin(
          facilityEquipmentItems,
          eq(facilityEquipmentItems.id, facilityEquipmentAnswers.itemId),
        )
        .leftJoin(facilityPhotos, eq(facilityPhotos.id, facilityEquipmentAnswers.photoId))
        .where(inArray(facilityEquipmentAnswers.checkId, ids))
        .orderBy(asc(facilityEquipmentItems.sortOrder), asc(facilityEquipmentItems.id)),
      this.names.namesOf(
        rows.flatMap((row) =>
          row.decidedBy === null ? [row.userId] : [row.userId, row.decidedBy],
        ),
      ),
    ]);
    const urls = await this.storage.publicUrls(
      answers.flatMap((row) => (row.fileId === null || row.purgedAt ? [] : [row.fileId])),
    );
    return rows.map((row) => {
      const own = answers.filter((answer) => answer.checkId === row.id);
      return {
        id: row.id,
        weekDate: row.weekDate,
        weekFrom: weekFrom(row.weekDate),
        userId: row.userId,
        userName: names.get(row.userId) ?? '',
        status: row.status,
        note: row.note,
        sentAt: row.sentAt,
        decidedAt: row.decidedAt,
        decidedByName: row.decidedBy === null ? null : (names.get(row.decidedBy) ?? ''),
        decisionNote: row.decisionNote,
        faulty: own.filter((answer) => answer.state === 'FAULTY').length,
        answers: own.map((answer) => ({
          itemId: answer.itemId,
          itemName: answer.itemName,
          state: answer.state,
          note: answer.note,
          photoId: answer.photoId,
          photoUrl:
            answer.fileId === null || answer.purgedAt ? null : (urls.get(answer.fileId) ?? null),
        })),
      };
    });
  }
}

/** A returned check is done again until a week after its own week closed. */
const mayResend = (check: { weekDate: string }, today: string): boolean =>
  today <= addDays(check.weekDate, FACILITY_EQUIPMENT_LATE_DAYS);

const answersOf = (tx: Tx, checkId: number) =>
  tx
    .select({
      itemId: facilityEquipmentAnswers.itemId,
      state: facilityEquipmentAnswers.state,
      note: facilityEquipmentAnswers.note,
      photoId: facilityEquipmentAnswers.photoId,
    })
    .from(facilityEquipmentAnswers)
    .where(eq(facilityEquipmentAnswers.checkId, checkId))
    .orderBy(asc(facilityEquipmentAnswers.itemId));
