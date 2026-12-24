import { Inject, Injectable } from '@nestjs/common';
import {
  DEFAULT_SCHEDULE,
  type EducationLevel,
  type EmployeeGender,
  type EmploymentType,
  HR_LIMITS,
  type JobLevel,
  type LeftReasonKind,
  type MaritalStatus,
  minutesOf,
  planOfDays,
  planOfSchedule,
  planOfShift,
  planOnDate,
  type PlanSource,
  type RosterDays,
  type Schedule,
  scheduleOnDate,
  TIME_PATTERN,
  type WeekPlan,
  weekdayIndex,
  WORKDAYS_PATTERN,
  type DayPlan,
} from '@tugeel/shared/hr';
import { businessDate } from '@tugeel/shared/time';
import { and, eq, gte, inArray, lte, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db, Tx } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { AppError, invalid, notFound } from '../../../common/errors/app-error';
import {
  type AuthContext,
  actorUserId,
  AuditService,
  StorageService,
  UserNamesService,
} from '../../identity';
import {
  hrEmployees,
  hrEmployeeSites,
  hrPositions,
  hrRosterDays,
  hrSchedules,
  hrSettings,
  hrWorkSites,
} from '../schema';
import { ATTENDANCE_MANAGE } from './work-sites.service';

export interface CompanySchedule extends Schedule {
  updatedAt: Date | null;
}

/** An employee's own terms over the company's (ADR-0131 #2); null = the company's value. */
export interface EmployeeTerms {
  tracked: boolean;
  workStart: string | null;
  workEnd: string | null;
  graceMinutes: number | null;
  workdays: string | null;
  siteIds: number[];
}

/** The employee's card (ADR-0144). */
export interface EmployeeCard {
  firstName: string | null;
  lastName: string | null;
  position: string | null;
  positionId: number | null;
  divisionId: number | null;
  employmentType: EmploymentType;
  gender: EmployeeGender | null;
  employedOn: string | null;
  leftOn: string | null;
  leftReason: string | null;
  photoFileId: number | null;
  scheduleId: number | null;
  externalRef: string | null;
  birthDate: string | null;
  education: EducationLevel | null;
  maritalStatus: MaritalStatus | null;
  district: string | null;
  jobLevel: JobLevel | null;
  leftReasonKind: LeftReasonKind | null;
  /** «Шууд дарга» (ADR-0378 #5). */
  managerUserId: number | null;
  /** «Ээлжийн хуваарьтай» (ADR-0396): the shift roster lists this person. */
  onRoster: boolean;
}

export interface Employee extends EmployeeTerms, EmployeeCard {
  userId: number;
  fullName: string;
  phone: string | null;
  lastLoginAt: Date | null;
  lockedUntil: Date | null;
  passwordSet: boolean;
  status: 'ACTIVE' | 'DISABLED';
  roles: string[];
  /** Today's schedule (the company's with the employee's own values over it, or their schedule's day). */
  schedule: Schedule;
  /** ADR-0144: the week the employee follows — their schedule's days, else the hours above. */
  plan: WeekPlan;
  /** The week is the person's own (a schedule or own hours), not the company's general hours. */
  ownPlan: boolean;
  /** ADR-0391: the roster's days inside the range asked for; each stands over the week's day. */
  roster: RosterDays;
  graceMinutes: number | null;
  /** The grace that applies (the own, else the company's). */
  grace: number;
}

/** What a day's plan is read from: the week, the roster's days of the range and the grace. */
export type EmployeePlan = Pick<Employee, 'plan' | 'roster' | 'grace'>;

/** What a date asks of this employee: the roster's day, else the week's (ADR-0391). */
export function planFor(employee: Pick<Employee, 'plan' | 'roster'>, date: string): DayPlan | null {
  return planOnDate(employee.plan, employee.roster, date);
}

/** Where a date's plan comes from: the company's general hours are nobody's promised shift. */
export function planSourceOf(
  employee: Pick<Employee, 'roster' | 'ownPlan'>,
  date: string,
): PlanSource {
  if (employee.roster.has(date)) return 'ROSTER';
  return employee.ownPlan ? 'OWN' : 'COMPANY';
}

/** The single-day schedule `summarizeDay` reads for this employee on a date (ADR-0144, ADR-0391). */
export function scheduleFor(employee: EmployeePlan, date: string): Schedule {
  const weekday = weekdayIndex(date);
  const day = planFor(employee, date);
  const week = employee.plan.map((entry, index) => (index === weekday ? day : entry));
  return scheduleOnDate(week, weekday, employee.grace);
}

const NO_ROSTER: RosterDays = new Map();

/**
 * The company schedule and each employee's terms (ADR-0131 #2): who is tracked, whose hours differ,
 * who may punch where. Read by the dashboard and the app; written by HR.
 */
@Injectable()
export class HrSettingsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly names: UserNamesService,
    private readonly storage: StorageService,
  ) {}

  /**
   * The public URLs of the people's card photos (ADR-0144), by user; a person without a photo is
   * absent. The supermarket till shows them on its sign-in screen (owner 2026-11-17).
   */
  async photoUrlsOf(userIds: readonly number[]): Promise<Map<number, string>> {
    if (userIds.length === 0) return new Map();
    const rows = await this.db
      .select({ userId: hrEmployees.userId, fileId: hrEmployees.photoFileId })
      .from(hrEmployees)
      .where(inArray(hrEmployees.userId, [...userIds]));
    const withPhoto = rows.flatMap((row) =>
      row.fileId === null ? [] : [{ userId: row.userId, fileId: row.fileId }],
    );
    const urls = await this.storage.publicUrls(withPhoto.map((row) => row.fileId));
    return new Map(
      withPhoto.flatMap((row) => {
        const url = urls.get(row.fileId);
        return url === undefined ? [] : [[row.userId, url] as const];
      }),
    );
  }

  async schedule(executor: Db | Tx = this.db): Promise<CompanySchedule> {
    const [row] = await executor.select().from(hrSettings).where(eq(hrSettings.id, 1)).limit(1);
    if (!row) return { ...DEFAULT_SCHEDULE, updatedAt: null };
    return {
      workStart: row.workStart,
      workEnd: row.workEnd,
      graceMinutes: row.graceMinutes,
      workdays: row.workdays,
      updatedAt: row.updatedAt,
    };
  }

  async updateSchedule(ctx: AuthContext, input: Schedule): Promise<CompanySchedule> {
    this.assertManage(ctx);
    checkSchedule(input);
    return inTransaction(this.db, async (tx) => {
      const before = await this.schedule(tx);
      await tx
        .insert(hrSettings)
        .values({ id: 1, ...input, updatedBy: actorUserId(ctx) })
        .onConflictDoUpdate({
          target: hrSettings.id,
          set: { ...input, updatedBy: actorUserId(ctx), updatedAt: sql`now()` },
        });
      await this.audit.record(tx, ctx, {
        action: 'UPDATE',
        entity: 'hr_settings',
        entityId: 1,
        before: { ...before, updatedAt: undefined },
        after: input,
      });
      return this.schedule(tx);
    });
  }

  /**
   * Every staff record with its terms; the dashboard and the app keep only ACTIVE tracked ones.
   * A reader of other days than today names them in `range`, so the roster's days come along.
   */
  async employees(
    executor: Db | Tx = this.db,
    range: { from: string; to: string } = { from: businessDate(), to: businessDate() },
  ): Promise<Employee[]> {
    const [staff, company, terms, sites, schedules, positions, rosters] = await Promise.all([
      this.names.allStaff(),
      this.schedule(executor),
      executor.select().from(hrEmployees),
      executor
        .select({ userId: hrEmployeeSites.userId, siteId: hrEmployeeSites.siteId })
        .from(hrEmployeeSites)
        .innerJoin(hrWorkSites, eq(hrWorkSites.id, hrEmployeeSites.siteId))
        .where(sql`${hrWorkSites.archivedAt} IS NULL`),
      executor
        .select({ id: hrSchedules.id, kind: hrSchedules.kind, days: hrSchedules.days })
        .from(hrSchedules),
      executor.select({ id: hrPositions.id, name: hrPositions.name }).from(hrPositions),
      this.rosterDays(executor, range),
    ]);
    const own = new Map(terms.map((row) => [row.userId, row]));
    const scheduleById = new Map(schedules.map((row) => [row.id, row]));
    const positionById = new Map(positions.map((row) => [row.id, row.name]));
    const today = businessDate();
    const siteIds = new Map<number, number[]>();
    for (const row of sites)
      siteIds.set(row.userId, [...(siteIds.get(row.userId) ?? []), row.siteId]);
    return staff.map((user) => {
      const mine = own.get(user.id);
      const employee: EmployeeTerms = {
        tracked: mine?.tracked ?? true,
        workStart: mine?.workStart ?? null,
        workEnd: mine?.workEnd ?? null,
        graceMinutes: mine?.graceMinutes ?? null,
        workdays: mine?.workdays ?? null,
        siteIds: siteIds.get(user.id) ?? [],
      };
      const merged: Schedule = {
        workStart: employee.workStart ?? company.workStart,
        workEnd: employee.workEnd ?? company.workEnd,
        graceMinutes: employee.graceMinutes ?? company.graceMinutes,
        workdays: employee.workdays ?? company.workdays,
      };
      const assigned = mine?.scheduleId ? scheduleById.get(mine.scheduleId) : undefined;
      const plan = assigned ? planOfDays(assigned.kind, assigned.days) : planOfSchedule(merged);
      const roster = rosters.get(user.id) ?? NO_ROSTER;
      return {
        userId: user.id,
        fullName: user.fullName,
        phone: user.phone,
        status: user.status,
        roles: user.roles,
        lastLoginAt: user.lastLoginAt,
        lockedUntil: user.lockedUntil,
        passwordSet: user.passwordSet,
        ...employee,
        firstName: mine?.firstName ?? null,
        lastName: mine?.lastName ?? null,
        position:
          mine?.positionId == null
            ? (mine?.position ?? null)
            : (positionById.get(mine.positionId) ?? mine.position),
        positionId: mine?.positionId ?? null,
        divisionId: mine?.divisionId ?? null,
        employmentType: mine?.employmentType ?? 'PERMANENT',
        gender: mine?.gender ?? null,
        employedOn: mine?.employedOn ?? null,
        leftOn: mine?.leftOn ?? null,
        leftReason: mine?.leftReason ?? null,
        photoFileId: mine?.photoFileId ?? null,
        scheduleId: mine?.scheduleId ?? null,
        externalRef: mine?.externalRef ?? null,
        birthDate: mine?.birthDate ?? null,
        education: mine?.education ?? null,
        maritalStatus: mine?.maritalStatus ?? null,
        district: mine?.district ?? null,
        jobLevel: mine?.jobLevel ?? null,
        leftReasonKind: mine?.leftReasonKind ?? null,
        managerUserId: mine?.managerUserId ?? null,
        onRoster: mine?.onRoster ?? false,
        plan,
        ownPlan: assigned !== undefined || employee.workStart !== null || employee.workEnd !== null,
        roster,
        grace: merged.graceMinutes,
        schedule: scheduleFor({ plan, roster, grace: merged.graceMinutes }, today),
      };
    });
  }

  /** The roster's typed days of a range, by person (ADR-0391). */
  private async rosterDays(
    executor: Db | Tx,
    range: { from: string; to: string },
  ): Promise<Map<number, Map<string, DayPlan | null>>> {
    const rows = await executor
      .select()
      .from(hrRosterDays)
      .where(and(gte(hrRosterDays.date, range.from), lte(hrRosterDays.date, range.to)));
    const byUser = new Map<number, Map<string, DayPlan | null>>();
    for (const row of rows) {
      const days = byUser.get(row.userId) ?? new Map<string, DayPlan | null>();
      days.set(
        row.date,
        row.startsAt === null || row.endsAt === null
          ? null
          : planOfShift({ start: row.startsAt, end: row.endsAt, breakMinutes: row.breakMinutes }),
      );
      byUser.set(row.userId, days);
    }
    return byUser;
  }

  async employee(
    userId: number,
    executor: Db | Tx = this.db,
    range?: { from: string; to: string },
  ): Promise<Employee> {
    const found = (await this.employees(executor, range)).find((row) => row.userId === userId);
    if (!found) throw notFound('user', userId);
    return found;
  }

  async updateEmployee(ctx: AuthContext, userId: number, input: EmployeeTerms): Promise<Employee> {
    this.assertManage(ctx);
    checkOwnTerms(input);
    return inTransaction(this.db, async (tx) => {
      const before = await this.employee(userId, tx);
      if (input.siteIds.length > 0) {
        const live = await tx
          .select({ id: hrWorkSites.id })
          .from(hrWorkSites)
          .where(
            and(inArray(hrWorkSites.id, input.siteIds), sql`${hrWorkSites.archivedAt} IS NULL`),
          );
        if (live.length !== new Set(input.siteIds).size) {
          throw invalid('siteIds', 'exists', 'a site is archived or unknown');
        }
      }
      const values = {
        tracked: input.tracked,
        workStart: input.workStart,
        workEnd: input.workEnd,
        graceMinutes: input.graceMinutes,
        workdays: input.workdays,
        updatedBy: actorUserId(ctx),
      };
      await tx
        .insert(hrEmployees)
        .values({ userId, ...values })
        .onConflictDoUpdate({
          target: hrEmployees.userId,
          set: { ...values, updatedAt: sql`now()` },
        });
      await tx.delete(hrEmployeeSites).where(eq(hrEmployeeSites.userId, userId));
      if (input.siteIds.length > 0) {
        await tx
          .insert(hrEmployeeSites)
          .values([...new Set(input.siteIds)].map((siteId) => ({ userId, siteId })));
      }
      await this.audit.record(tx, ctx, {
        action: 'UPDATE',
        entity: 'hr_employee',
        entityId: userId,
        before: termsOf(before),
        after: termsOf(input),
      });
      return this.employee(userId, tx);
    });
  }

  private assertManage(ctx: AuthContext): void {
    if (!ctx.permissions.has(ATTENDANCE_MANAGE)) {
      throw new AppError('FORBIDDEN', `the attendance settings need ${ATTENDANCE_MANAGE}`, {
        permission: ATTENDANCE_MANAGE,
      });
    }
  }
}

function termsOf(terms: EmployeeTerms): EmployeeTerms {
  return {
    tracked: terms.tracked,
    workStart: terms.workStart,
    workEnd: terms.workEnd,
    graceMinutes: terms.graceMinutes,
    workdays: terms.workdays,
    siteIds: [...terms.siteIds].sort((a, b) => a - b),
  };
}

function checkTime(path: string, value: string): void {
  if (!TIME_PATTERN.test(value)) throw invalid(path, 'time', `${path} is HH:mm`);
}

function checkGrace(value: number): void {
  if (!Number.isInteger(value) || value < 0 || value > HR_LIMITS.maxGraceMinutes) {
    throw invalid('graceMinutes', 'range', `the grace is 0–${HR_LIMITS.maxGraceMinutes} minutes`);
  }
}

function checkWorkdays(value: string): void {
  if (!WORKDAYS_PATTERN.test(value)) throw invalid('workdays', 'pattern', 'seven 0/1 flags');
  if (!value.includes('1')) throw invalid('workdays', 'some', 'at least one workday');
}

function checkSchedule(input: Schedule): void {
  checkTime('workStart', input.workStart);
  checkTime('workEnd', input.workEnd);
  if (minutesOf(input.workEnd) <= minutesOf(input.workStart)) {
    throw invalid('workEnd', 'afterStart', 'the day ends after it starts');
  }
  checkGrace(input.graceMinutes);
  checkWorkdays(input.workdays);
}

function checkOwnTerms(input: EmployeeTerms): void {
  if (input.workStart !== null) checkTime('workStart', input.workStart);
  if (input.workEnd !== null) checkTime('workEnd', input.workEnd);
  if (
    input.workStart !== null &&
    input.workEnd !== null &&
    minutesOf(input.workEnd) <= minutesOf(input.workStart)
  ) {
    throw invalid('workEnd', 'afterStart', 'the day ends after it starts');
  }
  if (input.graceMinutes !== null) checkGrace(input.graceMinutes);
  if (input.workdays !== null) checkWorkdays(input.workdays);
}
