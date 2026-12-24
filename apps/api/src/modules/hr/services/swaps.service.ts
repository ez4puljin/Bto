import { Inject, Injectable } from '@nestjs/common';
import {
  type DayPlan,
  ROSTER_LIMITS,
  sameDayPlan,
  type SwapStatus,
  WORKFORCE_LIMITS,
} from '@tugeel/shared/hr';
import { addDays, businessDate, isIsoDate } from '@tugeel/shared/time';
import { and, desc, eq, inArray, or, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db, Tx } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { AppError, invalid, notFound } from '../../../common/errors/app-error';
import { type AuthContext, AuditService, UserNamesService } from '../../identity';
import { hrShiftSwaps } from '../schema';
import { type Employee, HrSettingsService, planFor } from './hr-settings.service';
import { cellOf, employedIn, type RosterCell, RosterService } from './roster.service';
import { assertLeads, assertTeamReader, leads, seesTeamOf } from './team-scope';

/** A date of a swap with what each of the two works on it now. */
export interface SwapDay {
  date: string;
  own: RosterCell;
  peer: RosterCell;
}

export interface ShiftSwap {
  id: number;
  userId: number;
  fullName: string;
  peerUserId: number;
  peerName: string;
  onDate: string;
  peerDate: string | null;
  note: string | null;
  status: SwapStatus;
  /** The days as they stand before the swap; empty once it is decided. */
  days: SwapDay[];
  /** The caller may agree to it, decide it, or take it back. */
  mayAnswer: boolean;
  mayDecide: boolean;
  mayCancel: boolean;
  peerAnsweredAt: Date | null;
  decidedBy: string | null;
  decidedAt: Date | null;
  decisionNote: string | null;
  createdAt: Date;
}

const OPEN = ['PENDING_PEER', 'PENDING_MANAGER'] as const satisfies readonly SwapStatus[];
const LIST_LIMIT = 200;

type SwapRow = typeof hrShiftSwaps.$inferSelect;

/**
 * Swapping shifts (ADR-0391): an employee names a colleague of the same leader and a date (and,
 * when the colleague is repaid on another day, that date); the colleague agrees, the leader
 * approves, and the two get each other's days. Whoever really worked is who attendance, the daily
 * ratings and the videos count.
 */
@Injectable()
export class ShiftSwapsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly names: UserNamesService,
    private readonly settings: HrSettingsService,
    private readonly roster: RosterService,
  ) {}

  /** The caller's own swaps, asked by them or of them, newest first. */
  async mine(ctx: AuthContext): Promise<ShiftSwap[]> {
    const rows = await this.db
      .select()
      .from(hrShiftSwaps)
      .where(or(eq(hrShiftSwaps.userId, ctx.userId), eq(hrShiftSwaps.peerUserId, ctx.userId)))
      .orderBy(desc(hrShiftSwaps.createdAt), desc(hrShiftSwaps.id))
      .limit(LIST_LIMIT);
    return this.views(ctx, rows);
  }

  /** The swaps of the people the caller leads (or of everybody, for a reader of attendance). */
  async team(ctx: AuthContext, open: boolean): Promise<ShiftSwap[]> {
    assertTeamReader(ctx);
    const people = await this.settings.employees();
    const userIds = people.filter((person) => seesTeamOf(ctx, person)).map((row) => row.userId);
    if (userIds.length === 0) return [];
    const rows = await this.db
      .select()
      .from(hrShiftSwaps)
      .where(
        and(
          inArray(hrShiftSwaps.userId, userIds),
          open ? inArray(hrShiftSwaps.status, [...OPEN]) : undefined,
        ),
      )
      .orderBy(desc(hrShiftSwaps.createdAt), desc(hrShiftSwaps.id))
      .limit(LIST_LIMIT);
    return this.views(ctx, rows);
  }

  /** How many swaps wait for the caller to agree, and how many for them to approve. */
  async waiting(ctx: AuthContext): Promise<{ toAnswer: number; toDecide: number }> {
    const rows = await this.db
      .select({
        userId: hrShiftSwaps.userId,
        peerUserId: hrShiftSwaps.peerUserId,
        status: hrShiftSwaps.status,
      })
      .from(hrShiftSwaps)
      .where(inArray(hrShiftSwaps.status, [...OPEN]));
    const toAnswer = rows.filter(
      (row) => row.status === 'PENDING_PEER' && row.peerUserId === ctx.userId,
    ).length;
    const agreed = rows.filter((row) => row.status === 'PENDING_MANAGER');
    if (agreed.length === 0) return { toAnswer, toDecide: 0 };
    const people = new Map((await this.settings.employees()).map((row) => [row.userId, row]));
    const toDecide = agreed.filter((row) => {
      const person = people.get(row.userId);
      return person !== undefined && leads(ctx, person);
    }).length;
    return { toAnswer, toDecide };
  }

  async create(
    ctx: AuthContext,
    input: { peerUserId: number; onDate: string; peerDate: string | null; note: string | null },
  ): Promise<ShiftSwap> {
    const note = checkedNote(input.note, ROSTER_LIMITS.maxNote);
    const today = businessDate();
    const dates = [input.onDate, ...(input.peerDate === null ? [] : [input.peerDate])];
    for (const [path, date] of [
      ['onDate', input.onDate],
      ['peerDate', input.peerDate],
    ] as const) {
      if (date === null) continue;
      if (!isIsoDate(date)) throw invalid(path, 'isDate', 'YYYY-MM-DD');
      if (date < today) throw invalid(path, 'notPast', 'today or later');
      if (date > addDays(today, ROSTER_LIMITS.maxFutureDays)) {
        throw invalid(path, 'range', `at most ${ROSTER_LIMITS.maxFutureDays} days ahead`);
      }
    }
    if (input.peerDate === input.onDate) throw invalid('peerDate', 'different', 'another date');
    const { me, peer } = await this.pair(ctx.userId, input.peerUserId, dates);
    if (planFor(me, input.onDate) === null) {
      throw invalid('onDate', 'works', 'the one who asks works that day');
    }
    const plans = dates.map((date) => [planFor(me, date), planFor(peer, date)] as const);
    if (plans.flat().some(isFlexible)) {
      throw invalid('onDate', 'shift', 'flexible hours have no shift to swap');
    }
    if (plans.every(([mine, theirs]) => sameDayPlan(mine, theirs))) {
      throw invalid('onDate', 'different', 'both work the same shift');
    }
    const id = await inTransaction(this.db, async (tx) => {
      for (const userId of [me.userId, peer.userId].sort((a, b) => a - b)) {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(${SWAP_LOCK_SPACE}, ${userId})`);
      }
      const open = await tx
        .select({ onDate: hrShiftSwaps.onDate, peerDate: hrShiftSwaps.peerDate })
        .from(hrShiftSwaps)
        .where(
          and(
            inArray(hrShiftSwaps.status, [...OPEN]),
            or(
              inArray(hrShiftSwaps.userId, [me.userId, peer.userId]),
              inArray(hrShiftSwaps.peerUserId, [me.userId, peer.userId]),
            ),
          ),
        );
      const taken = open.find((swap) =>
        dates.some((date) => date === swap.onDate || date === swap.peerDate),
      );
      if (taken) {
        throw new AppError('SHIFT_SWAP_OPEN', 'a swap of one of the days is still open', {
          date: taken.onDate,
        });
      }
      const [row] = await tx
        .insert(hrShiftSwaps)
        .values({
          userId: me.userId,
          peerUserId: peer.userId,
          onDate: input.onDate,
          peerDate: input.peerDate,
          note,
        })
        .returning({ id: hrShiftSwaps.id });
      if (!row) throw new Error('swap insert returned no row');
      await this.audit.record(tx, ctx, {
        action: 'CREATE',
        entity: 'hr_shift_swap',
        entityId: row.id,
        after: {
          peerUserId: peer.userId,
          onDate: input.onDate,
          peerDate: input.peerDate,
          note,
        },
      });
      return row.id;
    });
    return this.one(ctx, id);
  }

  /** The colleague agrees or refuses. */
  async answer(ctx: AuthContext, id: number, agree: boolean): Promise<ShiftSwap> {
    await inTransaction(this.db, async (tx) => {
      const swap = await this.lock(tx, id);
      if (swap.peerUserId !== ctx.userId) throw notFound('hr_shift_swap', id);
      if (swap.status !== 'PENDING_PEER') throw decided(swap);
      await tx
        .update(hrShiftSwaps)
        .set({
          status: agree ? 'PENDING_MANAGER' : 'REJECTED',
          peerAnsweredAt: sql`now()`,
          updatedAt: sql`now()`,
        })
        .where(eq(hrShiftSwaps.id, id));
      await this.audit.record(tx, ctx, {
        action: agree ? 'AGREE' : 'REFUSE',
        entity: 'hr_shift_swap',
        entityId: id,
      });
    });
    return this.one(ctx, id);
  }

  /** The leader approves an agreed swap, or refuses one at any point before that. */
  async decide(
    ctx: AuthContext,
    id: number,
    input: { approve: boolean; note: string | null },
  ): Promise<ShiftSwap> {
    const note = checkedNote(input.note, WORKFORCE_LIMITS.maxDecisionNote);
    await inTransaction(this.db, async (tx) => {
      const swap = await this.lock(tx, id);
      assertLeads(ctx, await this.settings.employee(swap.userId, tx));
      const ready = input.approve
        ? swap.status === 'PENDING_MANAGER'
        : swap.status === 'PENDING_MANAGER' || swap.status === 'PENDING_PEER';
      if (!ready) throw decided(swap);
      if (input.approve) {
        await this.roster.exchangeInTx(
          tx,
          ctx,
          [swap.userId, swap.peerUserId],
          [swap.onDate, ...(swap.peerDate === null ? [] : [swap.peerDate])],
        );
      }
      await tx
        .update(hrShiftSwaps)
        .set({
          status: input.approve ? 'APPROVED' : 'REJECTED',
          decidedBy: ctx.userId,
          decidedAt: sql`now()`,
          decisionNote: note,
          updatedAt: sql`now()`,
        })
        .where(eq(hrShiftSwaps.id, id));
      await this.audit.record(tx, ctx, {
        action: input.approve ? 'APPROVE' : 'REJECT',
        entity: 'hr_shift_swap',
        entityId: id,
        after: { note },
      });
    });
    return this.one(ctx, id);
  }

  /** The one who asked takes an open swap back. */
  async cancel(ctx: AuthContext, id: number): Promise<ShiftSwap> {
    await inTransaction(this.db, async (tx) => {
      const swap = await this.lock(tx, id);
      if (swap.userId !== ctx.userId) throw notFound('hr_shift_swap', id);
      if (!isOpen(swap)) throw decided(swap);
      await tx
        .update(hrShiftSwaps)
        .set({ status: 'CANCELLED', updatedAt: sql`now()` })
        .where(eq(hrShiftSwaps.id, id));
      await this.audit.record(tx, ctx, {
        action: 'CANCEL',
        entity: 'hr_shift_swap',
        entityId: id,
      });
    });
    return this.one(ctx, id);
  }

  private async one(ctx: AuthContext, id: number): Promise<ShiftSwap> {
    const rows = await this.db.select().from(hrShiftSwaps).where(eq(hrShiftSwaps.id, id));
    const [swap] = await this.views(ctx, rows);
    if (!swap) throw notFound('hr_shift_swap', id);
    return swap;
  }

  /**
   * Both people with their days, both on the roster (ADR-0396); a colleague must have the same
   * leader, who then approves.
   */
  private async pair(
    userId: number,
    peerUserId: number,
    dates: readonly string[],
  ): Promise<{ me: Employee; peer: Employee }> {
    const sorted = [...dates].sort();
    const from = sorted[0] ?? businessDate();
    const people = await this.settings.employees(undefined, {
      from,
      to: sorted.at(-1) ?? from,
    });
    const me = people.find((person) => person.userId === userId);
    const peer = people.find((person) => person.userId === peerUserId);
    if (!me) throw notFound('user', userId);
    if (
      !peer ||
      peer.userId === me.userId ||
      !me.onRoster ||
      !peer.onRoster ||
      me.managerUserId === null ||
      peer.managerUserId !== me.managerUserId ||
      !employedIn(peer, from)
    ) {
      throw invalid('peerUserId', 'sameLeader', 'a colleague of the same leader');
    }
    return { me, peer };
  }

  private async views(ctx: AuthContext, rows: readonly SwapRow[]): Promise<ShiftSwap[]> {
    if (rows.length === 0) return [];
    const open = rows.filter(isOpen);
    const dates = open.flatMap((swap) => datesOf(swap)).sort();
    const today = businessDate();
    const [people, names] = await Promise.all([
      this.settings.employees(undefined, { from: dates[0] ?? today, to: dates.at(-1) ?? today }),
      this.names.namesOf([
        ...rows.flatMap((row) => [row.userId, row.peerUserId]),
        ...rows.flatMap((row) => (row.decidedBy === null ? [] : [row.decidedBy])),
      ]),
    ]);
    const byId = new Map(people.map((person) => [person.userId, person]));
    return rows.map((row) => {
      const own = byId.get(row.userId);
      const peer = byId.get(row.peerUserId);
      return {
        id: row.id,
        userId: row.userId,
        fullName: names.get(row.userId) ?? '',
        peerUserId: row.peerUserId,
        peerName: names.get(row.peerUserId) ?? '',
        onDate: row.onDate,
        peerDate: row.peerDate,
        note: row.note,
        status: row.status,
        days:
          isOpen(row) && own && peer
            ? datesOf(row).map((date) => ({
                date,
                own: cellOf(own, date),
                peer: cellOf(peer, date),
              }))
            : [],
        mayAnswer: row.status === 'PENDING_PEER' && row.peerUserId === ctx.userId,
        mayDecide: isOpen(row) && own !== undefined && leads(ctx, own),
        mayCancel: isOpen(row) && row.userId === ctx.userId,
        peerAnsweredAt: row.peerAnsweredAt,
        decidedBy: row.decidedBy === null ? null : (names.get(row.decidedBy) ?? null),
        decidedAt: row.decidedAt,
        decisionNote: row.decisionNote,
        createdAt: row.createdAt,
      };
    });
  }

  private async lock(tx: Tx, id: number): Promise<SwapRow> {
    const [row] = await tx.select().from(hrShiftSwaps).where(eq(hrShiftSwaps.id, id)).for('update');
    if (!row) throw notFound('hr_shift_swap', id);
    return row;
  }
}

/** The advisory-lock space that keeps two open swaps from naming one person's day twice. */
const SWAP_LOCK_SPACE = 72_026_390;

const isOpen = (swap: Pick<SwapRow, 'status'>): boolean =>
  (OPEN as readonly SwapStatus[]).includes(swap.status);
const isFlexible = (plan: DayPlan | null): boolean =>
  plan !== null && (plan.start === null || plan.end === null);
const datesOf = (swap: Pick<SwapRow, 'onDate' | 'peerDate'>): string[] =>
  swap.peerDate === null ? [swap.onDate] : [swap.onDate, swap.peerDate].sort();

function decided(swap: SwapRow): AppError {
  return new AppError('CONFLICT', `swap ${swap.id} is ${swap.status}`, { status: swap.status });
}

function checkedNote(value: string | null, max: number): string | null {
  const note = value?.trim() || null;
  if (note !== null && [...note].length > max) {
    throw invalid('note', 'maxLength', `at most ${max}`);
  }
  return note;
}
