import { hourlyPay, missedPay } from '@tugeel/shared/payroll';
import { useTranslation } from 'react-i18next';
import { useWorded, WEEKDAYS } from '@/features/hr/hr-helpers';
import { weekdayOf } from '@/lib/calendar';
import type { PayrollLine } from './payroll-api';
import { money } from './payroll-helpers';

const dotted = (date: string): string => date.replaceAll('-', '.');

/**
 * «Ирцийн суутгал» of a line (ADR-0391): the hour's pay, each planned day the person missed hours of
 * and what it costs. Nothing for a position whose attendance does not touch the salary.
 */
export function AttendanceCutSection({ line }: { line: PayrollLine }) {
  const { t } = useTranslation();
  const worded = useWorded();
  const basis = line.attendanceBasis;
  if (!basis) return null;
  const hour = hourlyPay(line.monthlySalary, basis.monthMinutes);
  return (
    <section aria-label={t('payroll.cut.title')} className="flex flex-col gap-2">
      <h3 className="flex flex-wrap items-baseline justify-between gap-x-3 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
        {t('payroll.cut.title')}
        <span className="font-mono text-sm text-foreground normal-case">
          {money(line.attendanceCut)}
        </span>
      </h3>
      {basis.days.length > 0 ? (
        <ul className="divide-y divide-border/80 rounded-xl border px-3">
          {basis.days.map((day) => (
            <li
              key={`${day.date} ${day.kind}`}
              className="grid grid-cols-[minmax(0,1fr)_auto_7rem] items-baseline gap-3 py-1.5 text-sm"
            >
              <span>
                <span className="font-mono">{dotted(day.date)}</span>{' '}
                {t(`hr.weekdays.${WEEKDAYS[weekdayOf(day.date)] ?? 'd0'}`)}
                <span className="ml-2 text-muted-foreground">
                  {t(`payroll.cut.kinds.${day.kind}`)}
                </span>
              </span>
              <span className="text-muted-foreground">{worded(day.minutes)}</span>
              <span className="text-right font-mono">
                {money(missedPay(line.monthlySalary, basis.monthMinutes, day.minutes).toFixed(2))}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="flex flex-col text-[0.8125rem] text-muted-foreground">
        {basis.from && basis.to ? (
          <p>
            {t('payroll.cut.counted', { from: dotted(basis.from), to: dotted(basis.to) })}
            {basis.days.length === 0 ? `. ${t('payroll.cut.none')}` : null}
          </p>
        ) : null}
        {hour && basis.missedMinutes > 0 ? (
          <p>
            {t('payroll.cut.missed', { duration: worded(basis.missedMinutes) })}
            {'. '}
            {t('payroll.cut.hour', {
              amount: money(hour.toFixed(2)),
              duration: worded(basis.monthMinutes),
            })}
          </p>
        ) : null}
        {basis.unplannedDays > 0 ? (
          <p className="text-warning">
            {t('payroll.cut.unplanned', { days: basis.unplannedDays })}
          </p>
        ) : null}
      </div>
    </section>
  );
}
