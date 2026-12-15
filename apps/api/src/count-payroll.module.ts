import { Injectable, Module } from '@nestjs/common';
import type { Tx } from './common/db/db.types';
import { type Actor } from './modules/identity';
import { COUNT_PAYROLL_DEDUCTIONS, type CountPayrollDeductions } from './modules/inventory';
import { PayrollModule, PayrollSourceDeductionsService } from './modules/payroll';

/**
 * ADR-0359 #7: a count's shortage charged to an employee becomes a STOCK_COUNT deduction of the
 * chosen month's pay. Payroll stays the only owner of deduction rows and its transaction gate.
 */
@Injectable()
export class CountPayrollDeductionsAdapter implements CountPayrollDeductions {
  constructor(private readonly payroll: PayrollSourceDeductionsService) {}

  async recordInTx(
    tx: Tx,
    actor: Actor,
    input: {
      sourceKey: string;
      sourceReference: string;
      month: string;
      allocations: readonly { userId: number; amount: string }[];
    },
  ): Promise<void> {
    await this.payroll.lockInTx(tx);
    await this.payroll.recordInTx(tx, actor, {
      sourceKind: 'STOCK_COUNT',
      sourceKey: input.sourceKey,
      sourceReference: input.sourceReference,
      requestedMonth: input.month,
      allocations: input.allocations,
    });
  }
}

@Module({
  imports: [PayrollModule],
  providers: [
    CountPayrollDeductionsAdapter,
    { provide: COUNT_PAYROLL_DEDUCTIONS, useExisting: CountPayrollDeductionsAdapter },
  ],
})
export class CountPayrollModule {}
