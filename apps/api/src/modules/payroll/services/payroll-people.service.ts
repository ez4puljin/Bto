import { Injectable } from '@nestjs/common';
import { type DayPlan, isEmployeeLeft, type PlanSource } from '@tugeel/shared/hr';
import { payrollMonthRange } from '@tugeel/shared/payroll';
import { HrSettingsService, planFor, planSourceOf, WorkforceService } from '../../hr';

/** An employee as payroll sees them: the card's names and dates, and whether attendance is tracked. */
export interface PayrollPerson {
  userId: number;
  fullName: string;
  positionId: number | null;
  positionSalaryEffectiveMonth: string | null;
  position: string | null;
  divisionId: number | null;
  divisionName: string | null;
  status: 'ACTIVE' | 'DISABLED';
  employedOn: string | null;
  leftOn: string | null;
  left: boolean;
  tracked: boolean;
  /** «Шууд дарга» (ADR-0378 #5): scores this person's manager-scored KPI items. */
  managerUserId: number | null;
}

/** What a person's month asks of them, day by day: the shift roster over their week (ADR-0391). */
export interface PersonPlan {
  onDate: (date: string) => DayPlan | null;
  sourceOn: (date: string) => PlanSource;
}

/**
 * The staff list from hr (one record per person, ADR-0145), read through hr's own services:
 * payroll keeps no copy of a name or a division beyond a payslip's snapshot.
 */
@Injectable()
export class PayrollPeopleService {
  constructor(
    private readonly workforce: WorkforceService,
    private readonly hrSettings: HrSettingsService,
  ) {}

  async all(): Promise<PayrollPerson[]> {
    const cards = await this.workforce.employees();
    return cards.map((card) => ({
      userId: card.userId,
      fullName: card.fullName,
      positionId: card.positionId,
      positionSalaryEffectiveMonth: card.positionSalaryEffectiveMonth,
      position: card.position,
      divisionId: card.divisionId,
      divisionName: card.divisionName,
      status: card.status,
      employedOn: card.employedOn,
      leftOn: card.leftOn,
      left: isEmployeeLeft(card),
      tracked: card.tracked,
      managerUserId: card.managerUserId,
    }));
  }

  async byId(): Promise<Map<number, PayrollPerson>> {
    return new Map((await this.all()).map((person) => [person.userId, person]));
  }

  /**
   * Each person's month as the time report plans it (the roster's days, else their schedule's, their
   * own or the company's hours): the fixed salary is split by its workdays (ADR-0235, 2026-11-21).
   */
  async plans(month: string): Promise<Map<number, PersonPlan>> {
    const employees = await this.hrSettings.employees(undefined, payrollMonthRange(month));
    return new Map(
      employees.map((employee) => [
        employee.userId,
        {
          onDate: (date) => planFor(employee, date),
          sourceOn: (date) => planSourceOf(employee, date),
        },
      ]),
    );
  }
}

/**
 * Who belongs on a month's run: employed at some point of it. One who left inside the month stays;
 * one who left before it, or whose account is closed without a date, does not (as the time report).
 */
export function employedIn(person: PayrollPerson, from: string, to: string): boolean {
  if (person.employedOn !== null && person.employedOn > to) return false;
  if (person.leftOn !== null) return person.leftOn >= from;
  return person.status === 'ACTIVE';
}
