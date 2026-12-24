import { Inject, Injectable } from '@nestjs/common';
import { PAYROLL_TURN_LIMITS, workedStretches } from '@tugeel/shared/payroll';
import { addDays, businessDate } from '@tugeel/shared/time';
import { eq, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db } from '../../../common/db/db.types';
import { HrReportsService } from '../../hr';
import { payrollRuns } from '../schema';
import { employedIn, PayrollPeopleService, type PayrollPerson } from './payroll-people.service';
import { PayrollRunsService } from './payroll-runs.service';
import { PayrollTermsService } from './payroll-terms.service';

export interface TurnStretch {
  from: string;
  to: string;
  workedDays: number;
  /** Here yesterday or today: the turn may still run. */
  running: boolean;
}

export interface TurnPerson {
  userId: number;
  fullName: string;
  position: string | null;
  hasTerms: boolean;
  /** The last day a turn already holds. */
  paidTo: string | null;
  unpaid: TurnStretch[];
}

/**
 * Who is paid by the turn, and the turns their punches show that nobody opened yet (ADR-0402). It
 * only suggests: the days are HR's to say, because the handover decides them, not the clock.
 */
@Injectable()
export class PayrollTurnsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly runs: PayrollRunsService,
    private readonly workers: PayrollPeopleService,
    private readonly terms: PayrollTermsService,
    private readonly reports: HrReportsService,
  ) {}

  async people(): Promise<TurnPerson[]> {
    const today = businessDate();
    const since = addDays(today, -PAYROLL_TURN_LIMITS.lookBackDays);
    const [everybody, byTurn, last] = await Promise.all([
      this.workers.all(),
      this.runs.turnPeople(),
      this.db
        .select({ userId: payrollRuns.turnUserId, to: sql<string>`max(${payrollRuns.turnTo})` })
        .from(payrollRuns)
        .where(eq(payrollRuns.kind, 'TURN'))
        .groupBy(payrollRuns.turnUserId),
    ]);
    const paidTo = new Map(last.map((row) => [row.userId, row.to]));
    const listed = everybody
      .filter((person) => byTurn.has(person.userId) && employedIn(person, since, today))
      .sort((a, b) => a.fullName.localeCompare(b.fullName, 'mn'));
    return Promise.all(
      listed.map((person) => this.personOf(person, paidTo.get(person.userId) ?? null, today)),
    );
  }

  private async personOf(
    person: PayrollPerson,
    paidTo: string | null,
    today: string,
  ): Promise<TurnPerson> {
    const since = addDays(today, -PAYROLL_TURN_LIMITS.lookBackDays);
    const from = paidTo !== null && paidTo >= since ? addDays(paidTo, 1) : since;
    const [terms, report] = await Promise.all([
      this.terms.activeFor(this.db, today.slice(0, 7), person.userId),
      from > today ? { rows: [] } : this.reports.days({ from, to: today, userId: person.userId }),
    ]);
    const worked = report.rows.filter((row) => row.firstIn !== null).map((row) => row.date);
    return {
      userId: person.userId,
      fullName: person.fullName,
      position: person.position,
      hasTerms: terms !== null,
      paidTo,
      unpaid: workedStretches(worked).map((stretch) => ({
        from: stretch.from,
        to: stretch.to,
        workedDays: stretch.days,
        running: stretch.to >= addDays(today, -1),
      })),
    };
  }
}
