import type { TFunction } from 'i18next';
import { formatMnt } from '../format/format';
import type { PayslipItem } from './api';
import { percentText } from './logic';

export type KpiBasis = NonNullable<PayslipItem['basis']>;

/** What the score was made of: the ratings, the sales plan or the race (ADR-0385, ADR-0386). */
export function basisLines(t: TFunction, basis: KpiBasis): string[] {
  const day = (date: string) => date.replaceAll('-', '.');
  if (basis.from === null) return [t('payroll.ratings.basisWhole')];
  if (basis.kind === 'SALES_PLAN') {
    const { plan, share } = basis;
    if (!plan) return [t('payroll.basis.planNone')];
    return [
      t('payroll.basis.plan', {
        place: plan.place,
        from: day(plan.from),
        to: day(plan.to),
        actual: formatMnt(plan.actual),
        amount: formatMnt(plan.amount),
        percent: `${percentText(plan.percent) ?? '0'}%`,
      }),
      plan.met === null
        ? t('payroll.basis.planRunning')
        : t(plan.met ? 'payroll.basis.planMet' : 'payroll.basis.planMissed'),
      ...(share ? [t('payroll.basis.share', share)] : []),
    ];
  }
  if (basis.kind === 'SALES_RACE') {
    const { race } = basis;
    if (!race) return [];
    return [
      t('payroll.basis.race', {
        rank: race.rank,
        of: race.of,
        sales: formatMnt(race.sales),
        prize: formatMnt(race.prize),
      }),
      ...(race.final ? [] : [t('payroll.basis.raceRunning')]),
    ];
  }
  if (basis.kind === 'UNIT_CUTS') {
    const { cuts } = basis;
    if (!cuts) return [t('payroll.basis.cutsUnset')];
    if (cuts.count === 0) return [t('payroll.basis.cutsNone')];
    return [
      t('payroll.basis.cuts', {
        count: cuts.count,
        each: formatMnt(cuts.each),
        total: formatMnt(cuts.total),
      }),
    ];
  }
  if (basis.kind === 'ACCURACY') {
    const { accuracy } = basis;
    if (!accuracy || accuracy.all === 0) return [t('payroll.basis.accuracyNone')];
    return [
      t('payroll.basis.accuracy', {
        ...accuracy,
        percent: `${percentText(basis.measuredPercent) ?? '0'}%`,
      }),
    ];
  }
  if (basis.kind === 'SHELF') {
    const { shelf } = basis;
    if (!shelf) return [];
    return [
      shelf.reviewPercent === null
        ? t('payroll.basis.shelfNoReview')
        : t('payroll.basis.shelfReview', {
            days: shelf.reviewedDays,
            percent: `${percentText(shelf.reviewPercent) ?? '0'}%`,
          }),
      ...(shelf.videoPercent === null
        ? []
        : [
            t('payroll.basis.shelfVideo', {
              days: shelf.ratedVideoDays,
              without: shelf.daysWithoutVideo,
              percent: `${percentText(shelf.videoPercent) ?? '0'}%`,
            }),
          ]),
    ];
  }
  if (basis.kind === 'DAYS_DONE') {
    const { days } = basis;
    return [
      days && days.due > 0 ? t('payroll.basis.days', { ...days }) : t('payroll.basis.daysNone'),
    ];
  }
  if (basis.kind === 'WEEKS_DONE') {
    const { weeks } = basis;
    return [
      weeks && weeks.due > 0
        ? t('payroll.basis.weeks', { ...weeks })
        : t('payroll.basis.weeksNone'),
    ];
  }
  if (basis.kind === 'CHARGES') {
    const { charges } = basis;
    if (!charges || charges.outages + charges.overstock === 0) {
      return [t('payroll.basis.chargesNone')];
    }
    return [t('payroll.basis.charges', { ...charges, total: formatMnt(charges.total) })];
  }
  if (basis.kind === 'COUNTS') {
    const { counts, good, fair, poor } = basis;
    if (!counts || counts.all === 0) return [t('payroll.basis.countsNone')];
    return [
      t('payroll.basis.counts', {
        ...counts,
        good,
        fair,
        poor,
        percent: `${percentText(basis.measuredPercent) ?? '0'}%`,
      }),
    ];
  }
  if (basis.measuredPercent === null) return [];
  return [
    t('payroll.ratings.basis', {
      good: basis.good,
      fair: basis.fair,
      poor: basis.poor,
      percent: `${percentText(basis.measuredPercent) ?? '0'}%`,
    }),
  ];
}

/** The days before the KPIs began, earned whole; none when there are none. */
export function basisFullLine(t: TFunction, basis: KpiBasis): string[] {
  if (basis.from === null || basis.fullDays <= 0) return [];
  return [
    t('payroll.ratings.basisFull', {
      days: basis.fullDays,
      from: basis.from.replaceAll('-', '.'),
    }),
  ];
}
