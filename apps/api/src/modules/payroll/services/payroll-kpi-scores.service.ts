import { Inject, Injectable } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import {
  isBuiltKpiSource,
  kpiCountedSpan,
  kpiDueInMonth,
  kpiPaidMonthly,
  payrollMonthRange,
  salaryDays,
} from '@tugeel/shared/payroll';
import { DB } from '../../../common/db/db.tokens';
import type { Db } from '../../../common/db/db.types';
import {
  KPI_MEASURES,
  type KpiMeasureRequest,
  type KpiMeasures,
  type MeasuredKpiScore,
} from '../kpi-measures';
import { PayrollKpiRatingsService } from './payroll-kpi-ratings.service';
import { employedIn, PayrollPeopleService } from './payroll-people.service';
import { PayrollPositionKpisService } from './payroll-position-kpis.service';
import { PayrollSettingsService } from './payroll-settings.service';

/**
 * Every score of a month Bto knows without a person typing it: the ratings' averages (ADR-0385) and
 * the measures of the tills (ADR-0386), by employee and item key.
 */
@Injectable()
export class PayrollKpiScoresService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly moduleRef: ModuleRef,
    private readonly ratings: PayrollKpiRatingsService,
    private readonly people: PayrollPeopleService,
    private readonly positionKpis: PayrollPositionKpisService,
    private readonly settings: PayrollSettingsService,
  ) {}

  async scoresOf(month: string): Promise<Map<number, Map<string, MeasuredKpiScore>>> {
    const [rated, measured] = await Promise.all([
      this.ratings.scoresOf(month),
      this.measured(month),
    ]);
    const scores = new Map<number, Map<string, MeasuredKpiScore>>();
    const add = (userId: number, itemKey: string, score: MeasuredKpiScore) => {
      const own = scores.get(userId) ?? new Map<string, MeasuredKpiScore>();
      own.set(itemKey, score);
      scores.set(userId, own);
    };
    for (const [userId, items] of rated) {
      for (const [itemKey, score] of items) add(userId, itemKey, score);
    }
    for (const { userId, itemKey, scorePercent, basis } of measured) {
      add(userId, itemKey, { scorePercent, basis });
    }
    return scores;
  }

  /** What the bound measures say of every item that names one of them. */
  private async measured(month: string) {
    const measures = this.measures();
    if (!measures) return [];
    const [people, items, plans, kpiFrom] = await Promise.all([
      this.people.all(),
      this.positionKpis.itemsByPosition(this.db),
      this.people.plans(month),
      this.settings.kpiFrom(),
    ]);
    const range = payrollMonthRange(month);
    const requests: KpiMeasureRequest[] = [];
    for (const person of people) {
      if (person.positionId === null || !employedIn(person, range.from, range.to)) continue;
      const plan = plans.get(person.userId);
      for (const item of items.get(person.positionId) ?? []) {
        // The attendance score is the runs' own (the time report is read with the salary's days).
        if (item.source === 'ATTENDANCE' || item.source === 'MANUAL') continue;
        if (!isBuiltKpiSource(item.source)) continue;
        if (!kpiPaidMonthly(item.frequency) && !kpiDueInMonth(item.frequency, month)) continue;
        requests.push({
          userId: person.userId,
          positionId: person.positionId,
          itemKey: item.key,
          source: item.source,
          amount: item.amount,
          thresholdPercent: item.thresholdPercent,
          prizes: item.prizes,
          unitCut: item.unitCut,
          span: kpiCountedSpan(month, kpiFrom, { from: person.employedOn, to: person.leftOn }),
          share: plan ? salaryDays(month, plan.onDate, person.employedOn, person.leftOn) : null,
        });
      }
    }
    return requests.length === 0 ? [] : measures.measure(month, requests);
  }

  private measures(): KpiMeasures | null {
    try {
      return this.moduleRef.get<KpiMeasures>(KPI_MEASURES, { strict: false });
    } catch {
      return null;
    }
  }
}
