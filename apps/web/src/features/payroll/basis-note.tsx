import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import type { PayrollKpiBasis } from './payroll-api';
import { money, percent } from './payroll-helpers';

/** The plan an item was measured against and how it went (ADR-0386). */
function planLines(t: TFunction, basis: PayrollKpiBasis): string[] {
  const { plan, share } = basis;
  if (!plan) return [t('payroll.basis.planNone')];
  return [
    t('payroll.basis.plan', {
      place: plan.place,
      from: plan.from.replaceAll('-', '.'),
      to: plan.to.replaceAll('-', '.'),
      actual: money(plan.actual),
      amount: money(plan.amount),
      percent: percent(plan.percent),
    }),
    plan.met === null
      ? t('payroll.basis.planRunning')
      : t(plan.met ? 'payroll.basis.planMet' : 'payroll.basis.planMissed'),
    ...(share ? [t('payroll.basis.share', share)] : []),
  ];
}
/** The person's place among the others of their position. */
function raceLines(t: TFunction, basis: PayrollKpiBasis): string[] {
  const { race } = basis;
  if (!race) return [];
  return [
    t('payroll.basis.race', {
      rank: race.rank,
      of: race.of,
      sales: money(race.sales),
      prize: money(race.prize),
    }),
    ...(race.final ? [] : [t('payroll.basis.raceRunning')]),
  ];
}
/** The ratings of an item: how many of each and their average. */
function ratingLines(t: TFunction, basis: PayrollKpiBasis): string[] {
  return [
    basis.measuredPercent === null
      ? t('payroll.ratings.basisNothing')
      : t('payroll.ratings.basis', {
          good: basis.good,
          fair: basis.fair,
          poor: basis.poor,
          percent: percent(basis.measuredPercent),
        }),
  ];
}

/** ADR-0392: what was found, and the fixed amount each takes. */
function cutLines(t: TFunction, { cuts }: PayrollKpiBasis): string[] {
  if (!cuts) return [t('payroll.basis.cutsUnset')];
  if (cuts.count === 0) return [t('payroll.basis.cutsNone')];
  return [
    t('payroll.basis.cuts', {
      count: cuts.count,
      each: money(cuts.each),
      total: money(cuts.total),
    }),
  ];
}

function accuracyLines(t: TFunction, basis: PayrollKpiBasis): string[] {
  const { accuracy } = basis;
  if (!accuracy || accuracy.all === 0) return [t('payroll.basis.accuracyNone')];
  return [
    t('payroll.basis.accuracy', { ...accuracy, percent: percent(basis.measuredPercent ?? '0') }),
  ];
}

/** The counter on the spot and by video. */
function shelfLines(t: TFunction, { shelf }: PayrollKpiBasis): string[] {
  if (!shelf) return [];
  return [
    shelf.reviewPercent === null
      ? t('payroll.basis.shelfNoReview')
      : t('payroll.basis.shelfReview', {
          days: shelf.reviewedDays,
          percent: percent(shelf.reviewPercent),
        }),
    ...(shelf.videoPercent === null
      ? []
      : [
          t('payroll.basis.shelfVideo', {
            days: shelf.ratedVideoDays,
            without: shelf.daysWithoutVideo,
            percent: percent(shelf.videoPercent),
          }),
        ]),
  ];
}

function dayLines(t: TFunction, { days }: PayrollKpiBasis): string[] {
  if (!days || days.due === 0) return [t('payroll.basis.daysNone')];
  return [t('payroll.basis.days', { ...days })];
}

/** ADR-0393: the confirmed weekly checks of those a month asks for. */
function weekLines(t: TFunction, { weeks }: PayrollKpiBasis): string[] {
  if (!weeks || weeks.due === 0) return [t('payroll.basis.weeksNone')];
  return [t('payroll.basis.weeks', { ...weeks })];
}

/** The stocktakes the person was called to and how they took part. */
function countLines(t: TFunction, basis: PayrollKpiBasis): string[] {
  const { counts, good, fair, poor } = basis;
  if (!counts || counts.all === 0) return [t('payroll.basis.countsNone')];
  const share = percent(basis.measuredPercent ?? '0');
  return [t('payroll.basis.counts', { ...counts, good, fair, poor, percent: share })];
}

/** ADR-0395: the outages and overstock the person answered for. */
function chargeLines(t: TFunction, { charges }: PayrollKpiBasis): string[] {
  if (!charges || charges.outages + charges.overstock === 0) {
    return [t('payroll.basis.chargesNone')];
  }
  return [t('payroll.basis.charges', { ...charges, total: money(charges.total) })];
}

const LINES: Record<PayrollKpiBasis['kind'], (t: TFunction, basis: PayrollKpiBasis) => string[]> = {
  RATINGS: ratingLines,
  SALES_PLAN: planLines,
  SALES_RACE: raceLines,
  UNIT_CUTS: cutLines,
  ACCURACY: accuracyLines,
  SHELF: shelfLines,
  DAYS_DONE: dayLines,
  WEEKS_DONE: weekLines,
  COUNTS: countLines,
  CHARGES: chargeLines,
};

/** What the approval waits for, where it is not a rating. */
const MISSING: Partial<Record<PayrollKpiBasis['kind'], 'payroll.basis.weeksWaiting'>> = {
  WEEKS_DONE: 'payroll.basis.weeksWaiting',
};

/** What an item's score was made of, and what is still missing. */
export function BasisNote({ basis }: { basis: PayrollKpiBasis }) {
  const { t } = useTranslation();
  const lines = [
    ...(basis.from === null ? [t('payroll.ratings.basisWhole')] : LINES[basis.kind](t, basis)),
    basis.from !== null && basis.fullDays > 0
      ? t('payroll.ratings.basisFull', {
          days: basis.fullDays,
          from: basis.from.replaceAll('-', '.'),
        })
      : null,
  ].filter((text) => text !== null);
  return (
    <span className="mt-1 block text-xs whitespace-normal text-muted-foreground">
      {lines.map((text) => (
        <span key={text} className="block">
          {text}
        </span>
      ))}
      {basis.missing > 0 ? (
        <span className="block text-destructive">
          {t(MISSING[basis.kind] ?? 'payroll.ratings.basisMissing', { count: basis.missing })}
        </span>
      ) : null}
    </span>
  );
}
