import { isPayrollMonth, type PayrollRunKind } from '@tugeel/shared/payroll';
import { businessDate } from '@tugeel/shared/time';
import { sql } from 'drizzle-orm';
import type { Tx } from '../../common/db/db.types';
import { invalid } from '../../common/errors/app-error';

/** All payroll writers acquire month locks in ascending month order. */
export async function lockMonth(tx: Tx, month: string): Promise<void> {
  const key = Number.parseInt(month.replace('-', ''), 10);
  await tx.execute(sql`SELECT pg_advisory_xact_lock(${72_026_235}, ${key})`);
}

/**
 * The last month whose advances and deductions a run may take: a month's run its own only, a turn's
 * everything due by the day it is paid. A turn that ended in December and is approved in January
 * takes the shortage its handover stocktake put on January (ADR-0402).
 */
export function lastMonthTaken(run: { kind: PayrollRunKind; month: string }): string {
  const now = businessDate().slice(0, 7);
  return run.kind === 'TURN' && now > run.month ? now : run.month;
}

export function assertMonth(month: string, path = 'month'): void {
  if (!isPayrollMonth(month)) throw invalid(path, 'isMonth', 'YYYY-MM');
}
