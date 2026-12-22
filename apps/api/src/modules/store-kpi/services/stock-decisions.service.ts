import { Inject, Injectable } from '@nestjs/common';
import { isEmployeeLeft } from '@tugeel/shared/hr';
import { Decimal } from '@tugeel/shared/money';
import { amountCut, kpiCountedSpan, payrollMonthRange } from '@tugeel/shared/payroll';
import { businessDate } from '@tugeel/shared/time';
import { DB } from '../../../common/db/db.tokens';
import type { Db } from '../../../common/db/db.types';
import { AppError } from '../../../common/errors/app-error';
import { WorkforceService } from '../../hr';
import type { AuthContext } from '../../identity';
import {
  PayrollPositionKpisService,
  PayrollRunsService,
  PayrollSettingsService,
  PayrollTermsService,
} from '../../payroll';
import {
  PosStockDecisionsService,
  type StockDecisionInput,
  type StockDecisionView,
} from '../../pos';
import { assertPlanMonth } from './sales-plans.service';

/** Somebody a decision may charge: who holds a position with the stock KPI. */
export interface StockLiablePerson {
  userId: number;
  fullName: string;
  position: string | null;
  /** What of the KPI this month's decisions can take, and what they charged so far. */
  atStake: string;
  charged: string;
}

export interface StockDecisionMonth {
  month: string;
  /** The month's pay is approved: its decisions no longer change. */
  locked: boolean;
  rows: StockDecisionView[];
  people: { userId: number; name: string; count: number; total: string }[];
}

/** One charge as the person charged reads it. */
export type MyStockCharge = Pick<
  StockDecisionView,
  'id' | 'kind' | 'warehouseName' | 'productName' | 'outAt' | 'note' | 'decidedByName' | 'decidedAt'
> & { amount: string };

/** The most decisions a month's list shows. */
const LIST_LIMIT = 1000;

/**
 * Payroll's side of the floor organiser's decisions (ADR-0395): a decision counts in the month it
 * is made in, so it is refused once that month's pay is approved, and the open run takes the new
 * amounts at once.
 */
@Injectable()
export class StockDecisionsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly decisions: PosStockDecisionsService,
    private readonly workforce: WorkforceService,
    private readonly positionKpis: PayrollPositionKpisService,
    private readonly settings: PayrollSettingsService,
    private readonly terms: PayrollTermsService,
    private readonly runs: PayrollRunsService,
  ) {}

  async decide(ctx: AuthContext, input: StockDecisionInput): Promise<{ skipped: number }> {
    const month = businessDate().slice(0, 7);
    if (input.charges.length > 0) await this.assertOpen(month);
    const { skipped } = await this.decisions.decide(ctx, input, await this.settings.kpiFrom());
    await this.recompute(
      ctx,
      month,
      input.charges.map((charge) => charge.userId),
    );
    return { skipped };
  }

  async cancel(ctx: AuthContext, id: number): Promise<void> {
    const { day, userIds } = await this.decisions.one(id);
    const month = day.slice(0, 7);
    if (userIds.length > 0) await this.assertOpen(month);
    await this.decisions.cancel(ctx, id);
    await this.recompute(ctx, month, userIds);
  }

  /** Whoever holds a position with the stock KPI, with what this month already took off it. */
  async people(): Promise<StockLiablePerson[]> {
    const month = businessDate().slice(0, 7);
    const range = payrollMonthRange(month);
    const [employees, items, charges, kpiFrom, amountOf] = await Promise.all([
      this.workforce.employees(),
      this.positionKpis.itemsByPosition(this.db),
      this.decisions.charges(range),
      this.settings.kpiFrom(),
      this.terms.kpiItemAmounts(month),
    ]);
    const span = kpiCountedSpan(month, kpiFrom);
    return employees
      .filter((person) => !isEmployeeLeft(person) && person.positionId !== null)
      .flatMap((person) => {
        const defined = items.get(person.positionId!) ?? [];
        const item = defined.find((candidate) => candidate.source === 'STOCK_ORDERING');
        if (!item) return [];
        const amount = amountOf(person.userId, defined, item);
        const charged = charges
          .filter((charge) => charge.userId === person.userId)
          .reduce((sum, charge) => sum.plus(charge.amount), new Decimal(0));
        return [
          {
            userId: person.userId,
            fullName: person.fullName,
            position: person.position,
            atStake: amountCut({ amount, cut: amount, span }).total.toFixed(2),
            charged: charged.toFixed(2),
          },
        ];
      })
      .sort((a, b) => a.fullName.localeCompare(b.fullName, 'mn'));
  }

  /** «Хариуцлага»: the decisions made in a month, and what each person is charged. */
  async month(month: string, charged: boolean): Promise<StockDecisionMonth> {
    assertPlanMonth(month);
    const range = payrollMonthRange(month);
    const [rows, all, locked] = await Promise.all([
      this.decisions.list(range, { charged, limit: LIST_LIMIT }),
      charged
        ? Promise.resolve(null)
        : this.decisions.list(range, { charged: true, limit: LIST_LIMIT }),
      this.runs.isApproved(month),
    ]);
    const people = new Map<number, { name: string; count: number; total: Decimal }>();
    for (const charge of (all ?? rows).flatMap((row) => row.charges)) {
      const seen = people.get(charge.userId);
      people.set(charge.userId, {
        name: charge.name,
        count: (seen?.count ?? 0) + 1,
        total: (seen?.total ?? new Decimal(0)).plus(charge.amount),
      });
    }
    return {
      month,
      locked,
      rows,
      people: [...people]
        .sort(([, a], [, b]) => b.total.cmp(a.total) || a.name.localeCompare(b.name, 'mn'))
        .map(([userId, person]) => ({ userId, ...person, total: person.total.toFixed(2) })),
    };
  }

  /** What a person was charged in a month: each product, the amount and why. */
  async mine(ctx: AuthContext, month: string): Promise<MyStockCharge[]> {
    assertPlanMonth(month);
    const rows = await this.decisions.list(payrollMonthRange(month), {
      charged: true,
      limit: LIST_LIMIT,
      userId: ctx.userId,
    });
    return rows.flatMap((row) => {
      const own = row.charges.find((charge) => charge.userId === ctx.userId);
      if (!own) return [];
      const { id, kind, warehouseName, productName, outAt, note, decidedByName, decidedAt } = row;
      const amount = own.amount;
      return [
        { id, kind, warehouseName, productName, outAt, note, decidedByName, decidedAt, amount },
      ];
    });
  }

  private async assertOpen(month: string): Promise<void> {
    if (await this.runs.isApproved(month)) {
      throw new AppError('DOC_STATE_INVALID', `the pay of ${month} is approved`, { month });
    }
  }

  private async recompute(
    ctx: AuthContext,
    month: string,
    userIds: readonly number[],
  ): Promise<void> {
    if (userIds.length > 0) await this.runs.scoresChanged(ctx, month, userIds);
  }
}
