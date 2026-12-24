import { Inject, Injectable } from '@nestjs/common';
import {
  type DayPlan,
  DEFAULT_ROSTER_SHIFTS,
  type PlanSource,
  type ReportStatus,
  ROSTER_LIMITS,
  type RosterShift,
  sameDayPlan,
  type ShiftHours,
  shiftProblem,
  weekStart,
} from '@tugeel/shared/hr';
import { addDays, businessDate, isIsoDate } from '@tugeel/shared/time';
import { and, eq, gt, gte, inArray, lte, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db, Tx } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { AppError, invalid } from '../../../common/errors/app-error';
import { type AuthContext, actorUserId, AuditService } from '../../identity';
import { hrEmployees, hrRosterDays, hrSettings } from '../schema';
import { type Employee, HrSettingsService, planFor, planSourceOf } from './hr-settings.service';
import { HrReportsService } from './reports.service';
import { assertLeads, assertTeamReader, leads, seesTeamOf, TEAM_MANAGE } from './team-scope';
import { ATTENDANCE_MANAGE } from './work-sites.service';

/** One date of one person: the plan in force and, for a past day, what the punches say. */
export interface RosterCell {
  date: string;
  source: PlanSource;
  /** False: a day off. */
  works: boolean;
  start: string | null;
  end: string | null;
  breakMinutes: number;
  minutes: number;
  /** The day's status from attendance; null for a day to come or a person not tracked. */
  status: ReportStatus | null;
  lateMinutes: number;
}

export interface RosterPerson {
  userId: number;
  fullName: string;
  positionId: number | null;
  position: string | null;
  divisionId: number | null;
  managerUserId: number | null;
  /** The caller types this person's roster. */
  editable: boolean;
  days: RosterCell[];
}

export interface RosterBoard {
  from: string;
  to: string;
  today: string;
  shifts: RosterShift[];
  people: RosterPerson[];
}

/** A colleague a shift may be swapped with: the same leader's people on the roster. */
export interface RosterColleague {
  userId: number;
  fullName: string;
  position: string | null;
  samePosition: boolean;
  day: RosterCell;
}

export interface MyRoster {
  today: string;
  /** The person works by the roster and someone leads them, so a swap has an approver. */
  canSwap: boolean;
  days: RosterCell[];
}

/** One typed cell: a shift, a day off, or cleared (the weekly schedule applies again). */
export interface RosterCellInput {
  userId: number;
  date: string;
  kind: 'SHIFT' | 'OFF' | 'CLEAR';
  shift: ShiftHours | null;
}

type RosterRow = typeof hrRosterDays.$inferSelect;

/**
 * «Ээлжийн хуваарь» (ADR-0391): who works which shift on which date, typed by the person's leader
 * («Шууд дарга») or HR. A typed day stands over the weekly schedule wherever attendance is read.
 * Only the people marked «Ээлжийн хуваарьтай» on their card stand on it (ADR-0396).
 */
@Injectable()
export class RosterService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly settings: HrSettingsService,
    private readonly reports: HrReportsService,
  ) {}

  /**
   * The people on the roster whom the caller leads (or all of them, for a reader of attendance),
   * day by day. A range already over also shows whoever had a day typed in it and left the roster
   * since: they worked those shifts.
   */
  async board(ctx: AuthContext, from: string, to: string): Promise<RosterBoard> {
    assertTeamReader(ctx);
    checkRange(from, to);
    const today = businessDate();
    const [employees, shifts, report] = await Promise.all([
      this.settings.employees(undefined, { from, to }),
      this.shifts(),
      from > today ? Promise.resolve({ rows: [] }) : this.reports.days({ from, to }),
    ]);
    const seen = new Map(report.rows.map((row) => [`${row.userId}:${row.date}`, row]));
    const people = employees
      .filter(
        (person) =>
          seesTeamOf(ctx, person) &&
          employedIn(person, from) &&
          (person.onRoster || (to < today && hasTypedDay(person, from, to))),
      )
      .map((person): RosterPerson => {
        const days: RosterCell[] = [];
        for (let date = from; date <= to; date = addDays(date, 1)) {
          const row = seen.get(`${person.userId}:${date}`);
          days.push({
            ...cellOf(person, date),
            // Today is still running: nobody is absent before the day is over.
            status: row && !(date === today && row.status === 'ABSENT') ? row.status : null,
            lateMinutes: row?.lateMinutes ?? 0,
          });
        }
        return {
          userId: person.userId,
          fullName: person.fullName,
          positionId: person.positionId,
          position: person.position,
          divisionId: person.divisionId,
          managerUserId: person.managerUserId,
          editable: person.onRoster && leads(ctx, person),
          days,
        };
      })
      .sort(
        (a, b) =>
          (a.position ?? '').localeCompare(b.position ?? '', 'mn') ||
          a.fullName.localeCompare(b.fullName, 'mn'),
      );
    return { from, to, today, shifts, people };
  }

  /** The caller's own shifts. */
  async mine(ctx: AuthContext, from: string, to: string): Promise<MyRoster> {
    checkRange(from, to);
    const person = await this.settings.employee(ctx.userId, undefined, { from, to });
    const days: RosterCell[] = [];
    for (let date = from; date <= to; date = addDays(date, 1)) days.push(cellOf(person, date));
    return {
      today: businessDate(),
      canSwap: person.onRoster && person.managerUserId !== null,
      days,
    };
  }

  /** Whom the caller may swap with, and what each of them works on that date. */
  async colleagues(ctx: AuthContext, date: string): Promise<RosterColleague[]> {
    checkRange(date, date);
    const employees = await this.settings.employees(undefined, { from: date, to: date });
    const me = employees.find((person) => person.userId === ctx.userId);
    if (!me?.onRoster || me.managerUserId === null) return [];
    return employees
      .filter(
        (person) =>
          person.userId !== me.userId &&
          person.onRoster &&
          person.managerUserId === me.managerUserId &&
          employedIn(person, date),
      )
      .map((person) => ({
        userId: person.userId,
        fullName: person.fullName,
        position: person.position,
        samePosition: person.positionId !== null && person.positionId === me.positionId,
        day: cellOf(person, date),
      }))
      .sort(
        (a, b) =>
          (a.samePosition === b.samePosition ? 0 : a.samePosition ? -1 : 1) ||
          a.fullName.localeCompare(b.fullName, 'mn'),
      );
  }

  /**
   * Writes typed cells. In a week typed for the first time the days left empty become days off from
   * today on, so nobody without a schedule of their own is expected on a day nobody gave them.
   */
  async save(ctx: AuthContext, cells: readonly RosterCellInput[]): Promise<void> {
    if (cells.length === 0 || cells.length > ROSTER_LIMITS.maxCells) {
      throw invalid('cells', 'length', `1 to ${ROSTER_LIMITS.maxCells}`);
    }
    const today = businessDate();
    const keys = new Set<string>();
    for (const [index, cell] of cells.entries()) {
      const path = `cells.${index}`;
      if (!isIsoDate(cell.date)) throw invalid(`${path}.date`, 'isDate', 'YYYY-MM-DD');
      if (
        cell.date < addDays(today, -ROSTER_LIMITS.maxPastDays) ||
        cell.date > addDays(today, ROSTER_LIMITS.maxFutureDays)
      ) {
        throw invalid(`${path}.date`, 'range', 'too far from today');
      }
      const key = `${cell.userId}:${cell.date}`;
      if (keys.has(key)) throw invalid(`${path}.date`, 'unique', 'the day is given twice');
      keys.add(key);
      if ((cell.kind === 'SHIFT') !== (cell.shift !== null)) {
        throw invalid(`${path}.shift`, 'required', 'a shift has hours, a day off none');
      }
      const problem = cell.shift === null ? null : shiftProblem(cell.shift);
      if (problem !== null) throw invalid(`${path}.shift`, problem, 'not a shift');
    }
    const dates = cells.map((cell) => cell.date).sort();
    const first = dates[0] ?? today;
    const last = dates.at(-1) ?? today;
    const employees = new Map(
      (await this.settings.employees(undefined, { from: first, to: last })).map((person) => [
        person.userId,
        person,
      ]),
    );
    for (const cell of cells) {
      const person = employees.get(cell.userId);
      if (!person) throw invalid('cells', 'exists', `no employee ${cell.userId}`);
      assertLeads(ctx, person);
    }
    const byUser = new Map<number, RosterCellInput[]>();
    for (const cell of cells) byUser.set(cell.userId, [...(byUser.get(cell.userId) ?? []), cell]);
    await inTransaction(this.db, async (tx) => {
      for (const [userId, mine] of [...byUser].sort(([a], [b]) => a - b)) {
        await this.lockUser(tx, userId);
        await this.assertMember(tx, userId);
        const person = employees.get(userId);
        await this.writeInTx(tx, ctx, userId, mine, {
          fillWeeks: person !== undefined && !person.ownPlan,
        });
      }
    });
  }

  /**
   * «Ээлжийн хуваарьтай» on the employee's card (ADR-0396). Taken off the roster, a person follows
   * the weekly schedule again: the shifts typed after today are cleared, since nobody could see or
   * change them any more; the days until today stay as they were worked.
   */
  async setMember(ctx: AuthContext, userId: number, onRoster: boolean): Promise<void> {
    if (!ctx.permissions.has(ATTENDANCE_MANAGE)) {
      throw new AppError('FORBIDDEN', `the roster's people need ${ATTENDANCE_MANAGE}`, {
        permission: ATTENDANCE_MANAGE,
      });
    }
    await this.settings.employee(userId);
    await inTransaction(this.db, async (tx) => {
      await this.lockUser(tx, userId);
      const before = await this.isMember(tx, userId);
      if (before === onRoster) return;
      await tx
        .insert(hrEmployees)
        .values({ userId, onRoster, updatedBy: actorUserId(ctx) })
        .onConflictDoUpdate({
          target: hrEmployees.userId,
          set: { onRoster, updatedBy: actorUserId(ctx), updatedAt: sql`now()` },
        });
      await this.audit.record(tx, ctx, {
        action: 'UPDATE',
        entity: 'hr_employee',
        entityId: userId,
        before: { onRoster: before },
        after: { onRoster },
      });
      if (onRoster) return;
      const typed = await tx
        .select({ date: hrRosterDays.date })
        .from(hrRosterDays)
        .where(and(eq(hrRosterDays.userId, userId), gt(hrRosterDays.date, businessDate())));
      if (typed.length === 0) return;
      const cells = typed.map(({ date }): RosterCellInput => ({
        userId,
        date,
        kind: 'CLEAR',
        shift: null,
      }));
      await this.writeInTx(tx, ctx, userId, cells, { fillWeeks: false });
    });
  }

  private async isMember(tx: Tx, userId: number): Promise<boolean> {
    const [row] = await tx
      .select({ onRoster: hrEmployees.onRoster })
      .from(hrEmployees)
      .where(eq(hrEmployees.userId, userId));
    return row?.onRoster ?? false;
  }

  /** Read under the person's lock, so a shift is never typed for someone just taken off. */
  private async assertMember(tx: Tx, userId: number): Promise<void> {
    if (!(await this.isMember(tx, userId))) throw notMember(userId);
  }

  /** The named shifts; the leaders keep them, as the store's hours change. */
  async shifts(executor: Db | Tx = this.db): Promise<RosterShift[]> {
    const [row] = await executor
      .select({ shifts: hrSettings.shifts })
      .from(hrSettings)
      .where(eq(hrSettings.id, 1));
    return row?.shifts ?? [...DEFAULT_ROSTER_SHIFTS];
  }

  async saveShifts(ctx: AuthContext, input: readonly RosterShift[]): Promise<RosterShift[]> {
    if (!ctx.permissions.has(ATTENDANCE_MANAGE) && !ctx.permissions.has(TEAM_MANAGE)) {
      throw new AppError('FORBIDDEN', `the shifts need ${TEAM_MANAGE}`, {
        permission: TEAM_MANAGE,
      });
    }
    if (input.length > ROSTER_LIMITS.maxShifts) {
      throw invalid('shifts', 'maxLength', `at most ${ROSTER_LIMITS.maxShifts}`);
    }
    const names = new Set<string>();
    const shifts = input.map((shift, index): RosterShift => {
      const name = shift.name.replace(/\s+/g, ' ').trim();
      if (name.length === 0 || [...name].length > ROSTER_LIMITS.maxShiftName) {
        throw invalid(`shifts.${index}.name`, 'length', `1 to ${ROSTER_LIMITS.maxShiftName}`);
      }
      if (names.has(name.toLowerCase())) {
        throw invalid(`shifts.${index}.name`, 'unique', 'a shift of that name exists');
      }
      names.add(name.toLowerCase());
      const problem = shiftProblem(shift);
      if (problem !== null) throw invalid(`shifts.${index}.start`, problem, 'not a shift');
      return { name, start: shift.start, end: shift.end, breakMinutes: shift.breakMinutes };
    });
    return inTransaction(this.db, async (tx) => {
      const before = await this.shifts(tx);
      await tx
        .insert(hrSettings)
        .values({ id: 1, shifts, updatedBy: actorUserId(ctx) })
        .onConflictDoUpdate({
          target: hrSettings.id,
          set: { shifts, updatedBy: actorUserId(ctx), updatedAt: sql`now()` },
        });
      await this.audit.record(tx, ctx, {
        action: 'UPDATE',
        entity: 'hr_roster_shifts',
        entityId: 1,
        before: { shifts: before },
        after: { shifts },
      });
      return shifts;
    });
  }

  /**
   * Gives two people each other's days on the dates (an approved swap): the plans in force, wherever
   * they came from, are written as roster days. The caller holds the swap's row.
   */
  async exchangeInTx(
    tx: Tx,
    ctx: AuthContext,
    userIds: readonly [number, number],
    dates: readonly string[],
  ): Promise<void> {
    const sorted = [...dates].sort();
    const [from, to] = [sorted[0] ?? '', sorted.at(-1) ?? ''];
    for (const userId of [...userIds].sort((a, b) => a - b)) await this.lockUser(tx, userId);
    const people = await this.settings.employees(tx, { from, to });
    const [a, b] = userIds.map((userId) => people.find((person) => person.userId === userId));
    if (!a || !b) throw invalid('peerUserId', 'exists', 'no such employee');
    for (const person of [a, b]) if (!person.onRoster) throw notMember(person.userId);
    const typed = (person: Employee, date: string, plan: DayPlan | null): RosterCellInput => {
      if (plan === null) return { userId: person.userId, date, kind: 'OFF', shift: null };
      if (plan.start === null || plan.end === null) {
        throw new AppError('CONFLICT', 'flexible hours have no shift to swap', { date });
      }
      const shift = { start: plan.start, end: plan.end, breakMinutes: plan.breakMinutes };
      return { userId: person.userId, date, kind: 'SHIFT', shift };
    };
    const moved = sorted.filter((date) => !sameDayPlan(planFor(a, date), planFor(b, date)));
    if (moved.length === 0) return;
    for (const [person, other] of [
      [a, b],
      [b, a],
    ] as const) {
      const cells = moved.map((date) => typed(person, date, planFor(other, date)));
      await this.writeInTx(tx, ctx, person.userId, cells, { fillWeeks: false });
    }
  }

  private async writeInTx(
    tx: Tx,
    ctx: AuthContext,
    userId: number,
    cells: readonly RosterCellInput[],
    options: { fillWeeks: boolean },
  ): Promise<void> {
    const today = businessDate();
    const weeks = [...new Set(cells.map((cell) => weekStart(cell.date)))].sort();
    const from = weeks[0] ?? today;
    const to = addDays(weeks.at(-1) ?? today, 6);
    const existing = await tx
      .select()
      .from(hrRosterDays)
      .where(
        and(
          eq(hrRosterDays.userId, userId),
          gte(hrRosterDays.date, from),
          lte(hrRosterDays.date, to),
        ),
      );
    const before = new Map(existing.map((row) => [row.date, row]));
    const wanted = new Map(cells.map((cell) => [cell.date, cell]));
    if (options.fillWeeks) {
      for (const week of weeks) {
        const days = Array.from({ length: 7 }, (_, index) => addDays(week, index));
        const typed = days.some((date) => {
          const cell = wanted.get(date);
          return cell !== undefined && cell.kind !== 'CLEAR';
        });
        if (!typed || days.some((date) => before.has(date))) continue;
        for (const date of days) {
          if (date < today || wanted.has(date)) continue;
          wanted.set(date, { userId, date, kind: 'OFF', shift: null });
        }
      }
    }
    const cleared = [...wanted.values()].filter(
      (cell) => cell.kind === 'CLEAR' && before.has(cell.date),
    );
    const changed = [...wanted.values()].filter(
      (cell) => cell.kind !== 'CLEAR' && !sameRow(before.get(cell.date), cell),
    );
    if (cleared.length === 0 && changed.length === 0) return;
    if (cleared.length > 0) {
      await tx.delete(hrRosterDays).where(
        and(
          eq(hrRosterDays.userId, userId),
          inArray(
            hrRosterDays.date,
            cleared.map((cell) => cell.date),
          ),
        ),
      );
    }
    if (changed.length > 0) {
      await tx
        .insert(hrRosterDays)
        .values(
          changed.map((cell) => ({
            userId,
            date: cell.date,
            startsAt: cell.shift?.start ?? null,
            endsAt: cell.shift?.end ?? null,
            breakMinutes: cell.shift?.breakMinutes ?? 0,
            updatedBy: ctx.userId,
          })),
        )
        .onConflictDoUpdate({
          target: [hrRosterDays.userId, hrRosterDays.date],
          set: {
            startsAt: sql`excluded.starts_at`,
            endsAt: sql`excluded.ends_at`,
            breakMinutes: sql`excluded.break_minutes`,
            updatedBy: sql`excluded.updated_by`,
            updatedAt: sql`now()`,
          },
        });
    }
    const touched = [...cleared, ...changed].sort((a, b) => a.date.localeCompare(b.date));
    await this.audit.record(tx, ctx, {
      action: 'UPDATE',
      entity: 'hr_roster',
      entityId: userId,
      before: Object.fromEntries(
        touched.map((cell) => [cell.date, textOfRow(before.get(cell.date))]),
      ),
      after: Object.fromEntries(touched.map((cell) => [cell.date, textOf(cell)])),
    });
  }

  /** One person's roster is written one at a time. */
  private async lockUser(tx: Tx, userId: number): Promise<void> {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${ROSTER_LOCK_SPACE}, ${userId})`);
  }
}

/** The advisory-lock space of the roster's per-user locks. */
const ROSTER_LOCK_SPACE = 72_026_389;

/** What a date asks of a person, as a roster cell without the attendance. */
export function cellOf(person: Employee, date: string): RosterCell {
  const plan = planFor(person, date);
  return {
    date,
    source: planSourceOf(person, date),
    works: plan !== null,
    start: plan?.start ?? null,
    end: plan?.end ?? null,
    breakMinutes: plan?.breakMinutes ?? 0,
    minutes: plan?.minutes ?? 0,
    status: null,
    lateMinutes: 0,
  };
}

const notMember = (userId: number): AppError =>
  new AppError('ROSTER_NOT_MEMBER', `user ${userId} does not work by the roster`, { userId });

function hasTypedDay(person: Employee, from: string, to: string): boolean {
  for (let date = from; date <= to; date = addDays(date, 1)) {
    if (planSourceOf(person, date) === 'ROSTER') return true;
  }
  return false;
}

/** Still with the company at the start of the range. */
export function employedIn(person: Employee, from: string): boolean {
  return person.leftOn === null ? person.status === 'ACTIVE' : person.leftOn >= from;
}

function checkRange(from: string, to: string): void {
  if (!isIsoDate(from)) throw invalid('from', 'isDate', 'YYYY-MM-DD');
  if (!isIsoDate(to)) throw invalid('to', 'isDate', 'YYYY-MM-DD');
  if (to < from) throw invalid('to', 'afterFrom', 'on or after from');
  if (addDays(from, ROSTER_LIMITS.maxDays) <= to) {
    throw invalid('to', 'range', `at most ${ROSTER_LIMITS.maxDays} days`);
  }
}

function sameRow(row: RosterRow | undefined, cell: RosterCellInput): boolean {
  if (!row) return false;
  return (
    row.startsAt === (cell.shift?.start ?? null) &&
    row.endsAt === (cell.shift?.end ?? null) &&
    row.breakMinutes === (cell.shift?.breakMinutes ?? 0)
  );
}

/** «09:00-16:00», «09:00-18:00 (60)» with a break, «OFF», or null for a day not typed. */
function textOf(cell: RosterCellInput): string | null {
  if (cell.kind === 'CLEAR') return null;
  if (cell.shift === null) return 'OFF';
  const { start, end, breakMinutes } = cell.shift;
  return `${start}-${end}${breakMinutes > 0 ? ` (${breakMinutes})` : ''}`;
}

function textOfRow(row: RosterRow | undefined): string | null {
  if (!row) return null;
  if (row.startsAt === null || row.endsAt === null) return 'OFF';
  return `${row.startsAt}-${row.endsAt}${row.breakMinutes > 0 ? ` (${row.breakMinutes})` : ''}`;
}
