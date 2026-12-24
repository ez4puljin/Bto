import { Inject, Injectable } from '@nestjs/common';
import { Decimal } from '@tugeel/shared/money';
import type { KpiBasis, KpiFrequency, KpiSource } from '@tugeel/shared/payroll';
import { DB } from '../../../common/db/db.tokens';
import type { Db } from '../../../common/db/db.types';
import { type AuthContext, UserNamesService } from '../../identity';
import type { KpiSheetItem } from '../kpi-sheet';
import { itemEarned, positionSheet } from '../position-kpis';
import { PayrollKpiScoresService } from './payroll-kpi-scores.service';
import { PayrollPeopleService } from './payroll-people.service';
import { PayrollPositionKpisService } from './payroll-position-kpis.service';
import { PayrollRunsService } from './payroll-runs.service';
import { kpiItem, PayrollTermsService } from './payroll-terms.service';

export interface MyKpiItem {
  key: string;
  name: string;
  source: KpiSource;
  amount: string;
  /** Null: nobody can say yet. */
  scorePercent: string | null;
  earned: string | null;
  thresholdPercent: string | null;
  frequency: KpiFrequency;
  evaluatorName: string | null;
  basis: KpiBasis | null;
}

export interface MyKpiMonth {
  month: string;
  /** The month's pay is approved: these are its figures, not today's. */
  approved: boolean;
  amount: string;
  earned: string;
  items: MyKpiItem[];
}

/**
 * «Миний KPI» (the KPI pay plan, owner 2026-12-22): an employee's own KPIs of a month as they stand now, read from the same
 * scores the month's run takes. Until HR approves the month a hand-typed score is not shown: only
 * what Bto and the evaluators already know.
 */
@Injectable()
export class PayrollMyKpiService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly runs: PayrollRunsService,
    private readonly people: PayrollPeopleService,
    private readonly terms: PayrollTermsService,
    private readonly positionKpis: PayrollPositionKpisService,
    private readonly scores: PayrollKpiScoresService,
    private readonly names: UserNamesService,
  ) {}

  async month(ctx: AuthContext, month: string): Promise<MyKpiMonth> {
    if (await this.runs.isApproved(month)) {
      const approved = await this.approved(ctx, month);
      // Someone paid by the turn is on no month's run: their month stays as it stands today.
      if (approved || !(await this.runs.turnPeople()).has(ctx.userId)) {
        return approved ?? monthOf(month, true, []);
      }
    }
    const [terms, people, kpis] = await Promise.all([
      this.terms.activeFor(this.db, month, ctx.userId),
      this.people.byId(),
      this.positionKpis.itemsByPosition(this.db),
    ]);
    const person = people.get(ctx.userId);
    if (!terms || !person) return monthOf(month, false, []);
    const defined = person.positionId === null ? [] : (kpis.get(person.positionId) ?? []);
    const single = new Decimal(terms.kpiAmount).gt(0) ? [kpiItem(terms.kpiAmount)] : [];
    const sheet: KpiSheetItem[] =
      positionSheet(defined, terms.kpiAmount, month, person.managerUserId) ?? single;
    const [scores, names] = await Promise.all([
      this.scores.scoresOf(month, ctx.userId),
      this.names.namesOf(
        sheet.flatMap((item) => (item.evaluatorUserId ? [item.evaluatorUserId] : [])),
      ),
    ]);
    const own = scores.get(ctx.userId);
    return monthOf(
      month,
      false,
      sheet.map((item) => {
        const measured = own?.get(item.key);
        const score = measured?.scorePercent ?? null;
        return {
          key: item.key,
          name: item.name,
          source: item.source,
          amount: item.amount,
          scorePercent: score?.toString() ?? null,
          earned: score === null ? null : itemEarned(item, score).toFixed(2),
          thresholdPercent: item.thresholdPercent ?? null,
          frequency: item.frequency ?? 'MONTHLY',
          evaluatorName: item.evaluatorUserId ? (names.get(item.evaluatorUserId) ?? null) : null,
          basis: measured?.basis ?? null,
        };
      }),
    );
  }

  private async approved(ctx: AuthContext, month: string): Promise<MyKpiMonth | null> {
    const line = (await this.runs.myPayslips(ctx)).find(
      (one) => one.kind === 'MONTH' && one.month === month,
    );
    if (!line) return null;
    return monthOf(
      month,
      true,
      line.items.map((item) => ({
        key: item.key,
        name: item.name,
        source: item.source,
        amount: item.amount,
        scorePercent: item.scorePercent,
        earned: item.scorePercent === null ? null : item.earned,
        thresholdPercent: item.thresholdPercent,
        frequency: item.frequency,
        evaluatorName: item.evaluatorName,
        basis: item.basis,
      })),
    );
  }
}

const monthOf = (month: string, approved: boolean, items: MyKpiItem[]): MyKpiMonth => {
  const total = (values: (string | null)[]) =>
    values.reduce((sum, value) => sum.plus(value ?? 0), new Decimal(0)).toFixed(2);
  return {
    month,
    approved,
    amount: total(items.map((item) => item.amount)),
    earned: total(items.map((item) => item.earned)),
    items,
  };
};
