import { Inject, Injectable } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import {
  isBuiltKpiSource,
  kpiCountedSpan,
  kpiDueInMonth,
  kpiPaidMonthly,
  type KpiSource,
  kpiTurnSpan,
  payrollMonthRange,
  salaryDays,
  turnMonth,
} from '@tugeel/shared/payroll';
import { DB } from '../../../common/db/db.tokens';
import type { Db } from '../../../common/db/db.types';
import {
  KPI_MEASURES,
  type KpiMeasured,
  type KpiMeasureRequest,
  type KpiMeasures,
  type MeasuredKpiScore,
  type PayrollTurnDays,
  type TurnHandoverCount,
} from '../kpi-measures';
import { PayrollKpiRatingsService } from './payroll-kpi-ratings.service';
import { employedIn, PayrollPeopleService, type PayrollPerson } from './payroll-people.service';
import { PayrollPositionKpisService } from './payroll-position-kpis.service';
import { PayrollSettingsService } from './payroll-settings.service';
import { PayrollTermsService } from './payroll-terms.service';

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
    private readonly terms: PayrollTermsService,
  ) {}

  /** `userId`: only what this person's own scores need. */
  async scoresOf(
    month: string,
    userId?: number,
  ): Promise<Map<number, Map<string, MeasuredKpiScore>>> {
    const [rated, measured] = await Promise.all([
      this.ratings.scoresOf(month),
      this.measuredIn(month, userId),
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

  /** One person's scores for the days of a turn (ADR-0402), by item key. */
  async scoresOfTurn(turn: PayrollTurnDays): Promise<ReadonlyMap<string, MeasuredKpiScore>> {
    const month = turnMonth(turn.to);
    const [rated, requests] = await Promise.all([
      this.ratings.scoresOfTurn(turn),
      this.requestsOf(
        { month, ...turn },
        (person) => person.userId === turn.userId,
        (_person, kpiFrom) => ({ span: kpiTurnSpan(turn.from, turn.to, kpiFrom), share: null }),
      ),
    ]);
    const scores = new Map(rated);
    const measures = this.measures();
    // Everybody sells in a month's race; a turn has nobody to race with, so it is scored by hand.
    const own = requests.filter(({ source }) => source !== 'SALES_RACE');
    if (!measures || own.length === 0) return scores;
    for (const { itemKey, scorePercent, basis } of await measures.measureTurn(turn, own)) {
      scores.set(itemKey, { scorePercent, basis });
    }
    return scores;
  }

  /** The stocktakes that hand the turn over; none known without the module that reads them. */
  async handoverCounts(turn: PayrollTurnDays): Promise<TurnHandoverCount[]> {
    return (await this.measures()?.handoverCounts(turn)) ?? [];
  }

  /** What the bound measures say of every item that names one of them. */
  private async measuredIn(month: string, userId?: number): Promise<KpiMeasured[]> {
    const measures = this.measures();
    if (!measures) return [];
    const plans = await this.people.plans(month);
    const requests = await this.requestsOf(
      { month, ...payrollMonthRange(month) },
      // A race is run by everybody in it; every other measure is the person's own.
      (person, source) =>
        userId === undefined || person.userId === userId || source === 'SALES_RACE',
      (person, kpiFrom) => {
        const plan = plans.get(person.userId);
        return {
          span: kpiCountedSpan(month, kpiFrom, { from: person.employedOn, to: person.leftOn }),
          share: plan ? salaryDays(month, plan.onDate, person.employedOn, person.leftOn) : null,
        };
      },
    );
    return requests.length === 0 ? [] : measures.measure(month, requests);
  }

  /** Every item the bound measures are asked for, with its amount as the month's terms split it. */
  private async requestsOf(
    days: { month: string; from: string; to: string },
    asked: (person: PayrollPerson, source: KpiSource) => boolean,
    counted: (
      person: PayrollPerson,
      kpiFrom: string | null,
    ) => Pick<KpiMeasureRequest, 'span' | 'share'>,
  ): Promise<KpiMeasureRequest[]> {
    const [people, items, kpiFrom, amountOf] = await Promise.all([
      this.people.all(),
      this.positionKpis.itemsByPosition(this.db),
      this.settings.kpiFrom(),
      this.terms.kpiItemAmounts(days.month),
    ]);
    const requests: KpiMeasureRequest[] = [];
    for (const person of people) {
      if (person.positionId === null || !employedIn(person, days.from, days.to)) continue;
      const defined = items.get(person.positionId) ?? [];
      for (const item of defined) {
        // The attendance score is the runs' own (the time report is read with the salary's days).
        if (item.source === 'ATTENDANCE' || item.source === 'MANUAL') continue;
        if (!isBuiltKpiSource(item.source) || !asked(person, item.source)) continue;
        if (!kpiPaidMonthly(item.frequency) && !kpiDueInMonth(item.frequency, days.month)) continue;
        requests.push({
          userId: person.userId,
          positionId: person.positionId,
          itemKey: item.key,
          source: item.source,
          amount: amountOf(person.userId, defined, item),
          thresholdPercent: item.thresholdPercent,
          prizes: item.prizes,
          unitCut: item.unitCut,
          ...counted(person, kpiFrom),
        });
      }
    }
    return requests;
  }

  private measures(): KpiMeasures | null {
    try {
      return this.moduleRef.get<KpiMeasures>(KPI_MEASURES, { strict: false });
    } catch {
      return null;
    }
  }
}
