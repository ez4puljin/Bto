import { Decimal } from '@tugeel/shared/money';
import { kpiPaidMonthly } from '@tugeel/shared/payroll';
import { businessDate } from '@tugeel/shared/time';
import type { TFunction } from 'i18next';
import { type ReactNode, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import { PrintFrame } from '@/components/print-frame';
import { Input } from '@/components/ui/input';
import { useOrganisation } from '@/features/company/api';
import { useSetParam } from '@/lib/search-params';
import { cn } from '@/lib/utils';
import {
  type PayrollPositionKpiItem,
  type PayrollPositionPay,
  type PayrollTerms,
  useAllTerms,
  useKpiSettings,
  usePositionPays,
} from './payroll-api';
import { money, percent } from './payroll-helpers';
import { CELL, HEAD_CELL, INK } from './print-classes';
import { FactBand, PaySheet } from './print-sheet';

/**
 * A position's pay on paper (owner 2026-12-22, `/hr/payroll/positions/print?id=`): the base salary
 * and every KPI with who rates it, when and how it is computed, one A4 across per position, made
 * of what «Албан тушаалын KPI» holds now. Without `id`, every position that has KPI items.
 */
export function PositionKpisPrintPage() {
  const { t } = useTranslation();
  const [search] = useSearchParams();
  const setParam = useSetParam();
  const positions = usePositionPays();
  const terms = useAllTerms();
  const settings = useKpiSettings();
  const org = useOrganisation();
  const id = search.get('id');
  const from = search.get('from');
  const shown = useMemo(
    () =>
      (positions.data ?? []).filter((row) =>
        id === null ? row.items.length > 0 : String(row.positionId) === id,
      ),
    [positions.data, id],
  );
  const ready = positions.data && terms.data && settings.data && org.ready;
  return (
    <PrintFrame
      landscape
      ready={ready === true}
      error={positions.error ?? terms.error ?? settings.error}
      title={
        shown.length === 1
          ? t('payroll.web.print.positionTitle', { name: shown[0]!.name })
          : t('payroll.web.positions.title')
      }
      toolbar={
        <label className="flex items-center gap-2 text-sm">
          {t('payroll.web.print.validFrom')}
          <Input
            type="date"
            className="w-40"
            value={from ?? ''}
            onChange={(event) => setParam('from', event.target.value || null)}
          />
        </label>
      }
    >
      {() =>
        ready
          ? shown.map((position) => (
              <PositionSheet
                key={position.positionId}
                position={position}
                branch={branchOf(terms.data, position.positionId)}
                from={from || startOf(position, settings.data.kpiFrom)}
              />
            ))
          : null
      }
    </PrintFrame>
  );
}

/** The divisions the position's people work in. */
const branchOf = (terms: readonly PayrollTerms[], positionId: number): string =>
  [
    ...new Set(
      terms
        .filter((row) => !row.left && row.positionId === positionId)
        .flatMap((row) => row.divisionName ?? []),
    ),
  ]
    .sort((a, b) => a.localeCompare(b, 'mn'))
    .join(', ');

/** Since when the sheet stands: the day it was last changed, not before KPIs are counted. */
function startOf(position: PayrollPositionPay, kpiFrom: string | null): string {
  const changed = position.updatedAt ? businessDate(new Date(position.updatedAt)) : '';
  return kpiFrom && kpiFrom > changed ? kpiFrom : changed;
}

const paidMonthly = (item: PayrollPositionKpiItem): boolean =>
  item.evaluatorKind === 'AUTO' || kpiPaidMonthly(item.frequency);

function PositionSheet(props: { position: PayrollPositionPay; branch: string; from: string }) {
  const { t } = useTranslation();
  const { position } = props;
  const none = t('common.none');
  const facts = [
    ...(props.branch ? [{ label: t('payroll.web.print.branch'), value: props.branch }] : []),
    {
      label: t('payroll.web.print.validFrom'),
      value: props.from ? t('payroll.web.print.since', { date: props.from }) : none,
    },
    { label: t('payroll.web.print.kpiCount'), value: String(position.items.length) },
    { label: t('payroll.web.positions.base'), value: tugrik(position.baseSalary) },
    { label: t('payroll.web.print.kpiMax'), value: tugrik(position.kpiMonthlyTotal) },
    { label: t('payroll.web.print.monthMax'), value: tugrik(position.monthlyTotal) },
  ];
  return (
    <PaySheet
      title={t('payroll.web.print.positionTitle', { name: position.name })}
      subtitle={t('payroll.web.print.positionSubtitle')}
      signatures={[
        { role: t('payroll.web.print.prepared') },
        { role: t('payroll.web.print.acquainted') },
      ]}
    >
      <FactBand facts={facts} />
      <PayBar position={position} />
      {/* Many KPIs still have to end on one page with the signatures. */}
      <table
        className={cn(
          'mt-2 w-full',
          position.items.length > 5 && 'text-[0.6875rem] [&_td]:py-0.5 [&_th]:py-1',
        )}
      >
        <thead>
          <tr>
            <th className={cn(HEAD_CELL, 'w-7')}>{t('payroll.web.print.no')}</th>
            <th className={cn(HEAD_CELL, 'w-[25%]')}>{t('payroll.web.positions.items')}</th>
            <th className={cn(HEAD_CELL, 'text-right whitespace-nowrap')}>
              {t('payroll.web.print.max')}
            </th>
            <th className={HEAD_CELL}>{t('payroll.web.positions.evaluator')}</th>
            <th className={HEAD_CELL}>{t('payroll.web.print.when')}</th>
            <th className={cn(HEAD_CELL, 'w-[40%]')}>{t('payroll.web.print.how')}</th>
          </tr>
        </thead>
        <tbody>
          {position.items.map((item, index) => (
            <tr key={item.key} className="break-inside-avoid">
              <td className={CELL}>{index + 1}</td>
              <td className={cn(CELL, 'font-semibold')}>{item.name}</td>
              <td className={cn(CELL, 'text-right tabular-nums')}>{money(item.amount)}</td>
              <td className={CELL}>{whoOf(t, item)}</td>
              <td className={CELL}>{whenOf(t, item)}</td>
              <td className={CELL}>{howOf(t, item)}</td>
            </tr>
          ))}
          <tr className={cn(INK, 'break-inside-avoid bg-muted/50 font-semibold')}>
            <td className={SUM_CELL} />
            <td className={SUM_CELL}>{t('payroll.web.print.kpiSum')}</td>
            <td className={cn(SUM_CELL, 'text-right tabular-nums')}>
              {money(position.kpiMonthlyTotal)}
            </td>
            <td className={cn(SUM_CELL, 'font-normal')} colSpan={3}>
              {position.items.every(paidMonthly) ? '' : t('payroll.web.print.kpiSumMonthlyOnly')}
            </td>
          </tr>
        </tbody>
      </table>
      <div className="mt-2.5 grid grid-cols-[1fr_2fr_2fr] gap-6 text-[0.6875rem] break-inside-avoid">
        <Block title={t('payroll.web.print.ratings')}>
          {(['GOOD', 'FAIR', 'POOR'] as const).map((rating) => (
            <Pair
              key={rating}
              label={t(`payroll.ratings.outcomes.${rating}`)}
              value={t(`payroll.ratings.percent.${rating}`)}
            />
          ))}
        </Block>
        <Block title={t('payroll.web.print.changes')}>
          {position.deductAttendance ? (
            <Pair
              label={t('payroll.web.print.cuts.attendance')}
              value={t('payroll.web.print.cuts.attendanceHow')}
            />
          ) : null}
          <Pair
            label={t('payroll.web.line.deductionsCount')}
            value={t('payroll.web.print.cuts.countHow')}
          />
          <Pair
            label={t('payroll.web.line.deductionsExpiry')}
            value={t('payroll.web.print.cuts.expiryHow')}
          />
          <Pair
            label={t('payroll.web.print.cuts.manual')}
            value={t('payroll.web.print.cuts.manualHow')}
          />
        </Block>
        <Block title={t('payroll.web.print.rules')}>
          <ul className="list-disc pl-4">
            {(['tax', 'comment', 'seen', 'leave', 'approved'] as const).map((rule) => (
              <li key={rule}>{t(`payroll.web.print.ruleTexts.${rule}`)}</li>
            ))}
          </ul>
        </Block>
      </div>
    </PaySheet>
  );
}

const SUM_CELL = `${CELL} border-y border-foreground`;
const tugrik = (value: string): string => `${money(value)}₮`;

/** Of what the month's most is made: the base, then each monthly KPI by its number in the table. */
function PayBar({ position }: { position: PayrollPositionPay }) {
  const { t } = useTranslation();
  const total = new Decimal(position.monthlyTotal);
  if (total.lte(0)) return null;
  const share = (amount: string) =>
    `${new Decimal(amount).div(total).times(100).toDecimalPlaces(2).toString()}%`;
  return (
    <div aria-hidden className={cn(INK, 'mt-2 flex h-5 gap-0.5 text-[0.6875rem] font-semibold')}>
      <span
        className="flex items-center justify-center rounded-l bg-primary whitespace-nowrap text-primary-foreground"
        style={{ width: share(position.baseSalary) }}
      >
        {t('payroll.web.print.baseBar', { amount: tugrik(position.baseSalary) })}
      </span>
      {position.items.map((item, index) =>
        paidMonthly(item) ? (
          <span
            key={item.key}
            className="flex items-center justify-center bg-info-soft text-foreground last:rounded-r"
            style={{ width: share(item.amount) }}
          >
            {index + 1}
          </span>
        ) : null,
      )}
    </div>
  );
}

function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h2 className="mb-1 font-semibold">{title}</h2>
      {children}
    </section>
  );
}

function Pair({ label, value }: { label: string; value: string }) {
  return (
    <p className="flex justify-between gap-3 border-b py-0.5">
      <span className="shrink-0">{label}</span>
      <span className="text-right">{value}</span>
    </p>
  );
}

function whoOf(t: TFunction, item: PayrollPositionKpiItem): string {
  if (item.evaluatorKind === 'USER') return item.evaluatorName ?? '';
  if (item.evaluatorKind === 'MANAGER') return t('payroll.web.positions.evaluators.MANAGER');
  return item.source === 'MANUAL' ? '' : t(`payroll.web.print.who.${item.source}`);
}

function whenOf(t: TFunction, item: PayrollPositionKpiItem): string {
  return item.evaluatorKind === 'AUTO' && item.source !== 'MANUAL'
    ? t(`payroll.web.print.whenOf.${item.source}`)
    : t(`payroll.web.positions.frequencies.${item.frequency}`);
}

/** How the month's amount comes out, with the item's own numbers. */
function howOf(t: TFunction, item: PayrollPositionKpiItem): string {
  const threshold = new Decimal(item.thresholdPercent);
  if (item.evaluatorKind === 'AUTO' && item.source !== 'MANUAL') {
    const how = t(`payroll.web.print.howOf.${item.source}`, {
      cut: item.unitCut === null ? '' : tugrik(item.unitCut),
      percent: percent(threshold.gt(0) ? item.thresholdPercent : '100'),
      prizes: item.prizes
        .map((prize, index) =>
          t('payroll.web.print.prize', { place: index + 1, amount: tugrik(prize) }),
        )
        .join(', '),
    });
    // The plan's threshold is its bar, said above.
    return threshold.gt(0) && item.source !== 'SALES_PLAN' && item.source !== 'SALES_RACE'
      ? `${how} ${t('payroll.web.print.below', { percent: percent(item.thresholdPercent) })}`
      : how;
  }
  const how = t(
    ['DAILY', 'WEEKLY', 'BIWEEKLY'].includes(item.frequency)
      ? 'payroll.web.print.howOf.RATINGS'
      : 'payroll.web.print.howOf.SCORE',
  );
  return threshold.gt(0)
    ? `${how} ${t('payroll.web.print.below', { percent: percent(item.thresholdPercent) })}`
    : how;
}
