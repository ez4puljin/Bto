import { Inject, Injectable } from '@nestjs/common';
import type { PayrollSalaryEffective } from '@tugeel/shared/payroll';
import { and, eq, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { AppError, invalid, notFound } from '../../../common/errors/app-error';
import { type AuthContext, AuditService, StaffAccountsService } from '../../identity';
import { amountOf } from '../kpi-sheet';
import { lockMonth } from '../payroll-month';
import { assertPayroll, PAYROLL_MANAGE } from '../payroll.rights';
import { payrollRuns, payrollSalaries } from '../schema';
import { PayrollPeopleService } from './payroll-people.service';
import { PayrollRunsService } from './payroll-runs.service';
import { nextMonthOf, type PayTerms, PayrollTermsService } from './payroll-terms.service';

export interface SalaryInput {
  baseSalary: string;
  kpiAmount: string;
  effective: PayrollSalaryEffective;
}

/**
 * An employee's salary change (ADR-0359 #1): base salary and the KPI amount, from this month (the
 * month's DRAFT line follows at once; refused once the month is approved) or from the next.
 */
@Injectable()
export class PayrollSalariesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly accounts: StaffAccountsService,
    private readonly people: PayrollPeopleService,
    private readonly runs: PayrollRunsService,
    private readonly terms: PayrollTermsService,
  ) {}

  async save(ctx: AuthContext, userId: number, input: SalaryInput): Promise<PayTerms> {
    assertPayroll(ctx, PAYROLL_MANAGE);
    const person = (await this.people.byId()).get(userId);
    if (!person) throw notFound('employee', userId);
    const baseSalary = amountOf('baseSalary', input.baseSalary);
    const kpiAmount = amountOf('kpiAmount', input.kpiAmount);
    if (input.effective !== 'THIS_MONTH' && input.effective !== 'NEXT_MONTH')
      throw invalid('effective', 'isIn', 'THIS_MONTH or NEXT_MONTH');
    await inTransaction(this.db, async (tx) => {
      // The same first lock as HR's card writes, then the month's own.
      await this.accounts.lockAccess(tx);
      const current = await this.terms.salaryMonth(tx);
      const effectiveMonth = input.effective === 'THIS_MONTH' ? current : nextMonthOf(current);
      await lockMonth(tx, effectiveMonth);
      // A salary change of a month under review returns it to HR's draft (ADR-0359 #10).
      await this.runs.returnToDraftInTx(tx, ctx, effectiveMonth);
      const [run] = await tx
        .select({ status: payrollRuns.status })
        .from(payrollRuns)
        .where(eq(payrollRuns.month, effectiveMonth));
      if (run && run.status !== 'DRAFT') {
        throw new AppError('DOC_STATE_INVALID', `the payroll of ${effectiveMonth} is approved`, {
          status: run.status,
          month: effectiveMonth,
        });
      }
      const [prior] = await tx
        .select()
        .from(payrollSalaries)
        .where(
          and(
            eq(payrollSalaries.userId, userId),
            eq(payrollSalaries.effectiveMonth, effectiveMonth),
          ),
        );
      await tx
        .insert(payrollSalaries)
        .values({ userId, effectiveMonth, baseSalary, kpiAmount, updatedBy: ctx.userId })
        .onConflictDoUpdate({
          target: [payrollSalaries.userId, payrollSalaries.effectiveMonth],
          set: { baseSalary, kpiAmount, updatedBy: ctx.userId, updatedAt: sql`now()` },
        });
      await this.audit.record(tx, ctx, {
        action: prior ? 'UPDATE' : 'CREATE',
        entity: 'payroll_salary',
        entityId: userId,
        // Audit readers need not have payroll access: the amounts stay in payroll.
        after: {
          effectiveMonth,
          effective: input.effective,
          changed: !prior || !prior.baseSalary.eq(baseSalary) || !prior.kpiAmount.eq(kpiAmount),
        },
      });
      if (input.effective === 'THIS_MONTH')
        await this.runs.salaryChangedInTx(tx, effectiveMonth, userId);
    });
    return this.terms.one(userId);
  }
}
