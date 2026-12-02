import { addMonths, businessMonthStart } from '@tugeel/shared/time';
import { ChevronLeft, ChevronRight, Printer } from 'lucide-react';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import { EmptyState, FilterBar, ListCard } from '@/components/list';
import { PageHeader } from '@/components/page-header';
import { ProblemAlert } from '@/components/problem-alert';
import { Button } from '@/components/ui/button';
import { problemFromError } from '@/lib/problem';
import { useSetParam } from '@/lib/search-params';
import { cn } from '@/lib/utils';
import { type CleaningCell, useCleaningMonth } from './api';

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const PRINT_RULE = '@page { size: A4 landscape; margin: 8mm; }';

type Grade = 'GOOD' | 'FAIR' | 'POOR';

const GRADE_TONE: Record<Grade, string> = {
  GOOD: 'bg-success-soft text-success',
  FAIR: 'bg-warning-soft text-warning',
  POOR: 'bg-danger-soft text-destructive',
};

/**
 * The day's grade from its rated photos: «Сайн» 2, «Дунд» 1, «Муу» 0, the average read back as
 * the nearest grade; null while none is rated.
 */
function gradeOf(cell: { good: number; fair: number; poor: number }): Grade | null {
  const rated = cell.good + cell.fair + cell.poor;
  if (rated === 0) return null;
  const average = (cell.good * 2 + cell.fair) / rated;
  if (average >= 1.5) return 'GOOD';
  if (average >= 0.5) return 'FAIR';
  return 'POOR';
}

/** «Сайн» counts in full, «Дунд» by half, «Муу» not at all; a share of the rated photos. */
function scoreOf(row: { good: number; fair: number; poor: number }): number | null {
  const rated = row.good + row.fair + row.poor;
  if (rated === 0) return null;
  return Math.round(((row.good * 2 + row.fair) * 50) / rated);
}

/**
 * «Цэвэрлэгээний үнэлгээ» (owner 2026-12-02): every cleaner's month, one row each, a column a day
 * with the day's grade from the floor organiser's ratings, and the month's counts and score;
 * printed on one landscape A4.
 */
export function CleaningMonthPage() {
  const { t } = useTranslation();
  const [search] = useSearchParams();
  const setParam = useSetParam();
  const current = businessMonthStart().slice(0, 7);
  const asked = search.get('month') ?? '';
  const month = MONTH.test(asked) && asked <= current ? asked : current;
  const report = useCleaningMonth(month);
  const data = report.data;
  const days = useMemo(
    () =>
      Array.from(
        { length: data?.daysInMonth ?? 0 },
        (_, index) => `${month}-${String(index + 1).padStart(2, '0')}`,
      ),
    [data?.daysInMonth, month],
  );
  const cells = useMemo(() => {
    const map = new Map<string, CleaningCell>();
    for (const row of data?.rows ?? []) {
      for (const cell of row.days) map.set(`${row.userId}:${cell.date}`, cell);
    }
    return map;
  }, [data]);
  const move = (by: number) => {
    const next = addMonths(`${month}-01`, by).slice(0, 7);
    setParam('month', next === current ? null : next);
  };
  const rows = data?.rows ?? [];

  return (
    <div>
      <style>{PRINT_RULE}</style>
      <PageHeader
        title={t('facility.cleaningMonth.title')}
        description={t('facility.cleaningMonth.description')}
        actions={
          <Button variant="outline" size="sm" disabled={!data} onClick={() => window.print()}>
            <Printer />
            {t('common.print')}
          </Button>
        }
      />
      <FilterBar>
        <div className="flex items-center gap-1 print:hidden">
          <Button
            variant="outline"
            size="icon-sm"
            aria-label={t('facility.cleaningMonth.previous')}
            onClick={() => move(-1)}
          >
            <ChevronLeft />
          </Button>
          <span className="min-w-20 text-center font-mono text-sm font-semibold">{month}</span>
          <Button
            variant="outline"
            size="icon-sm"
            aria-label={t('facility.cleaningMonth.next')}
            disabled={month >= current}
            onClick={() => move(1)}
          >
            <ChevronRight />
          </Button>
        </div>
      </FilterBar>
      <ProblemAlert problem={problemFromError(report.error)} onRetry={report.refetch} />
      <h2 className="mb-2 hidden text-base font-semibold print:block">
        {t('facility.cleaningMonth.printTitle', { month })}
      </h2>
      <ListCard className="print:overflow-visible">
        {report.isPending ? (
          <p className="px-6 py-10 text-center text-sm text-muted-foreground">
            {t('common.loading')}
          </p>
        ) : rows.length === 0 ? (
          <EmptyState title={t('facility.cleaningMonth.empty')} />
        ) : (
          <div className="overflow-auto [scrollbar-width:thin] print:overflow-visible">
            <table className="w-full border-separate border-spacing-0 text-[0.75rem] print:text-[0.625rem]">
              <thead className="sticky top-0 z-10 bg-card">
                <tr>
                  <th className="sticky left-0 z-10 min-w-40 border-b bg-card px-3 py-2 text-left font-semibold print:min-w-0 print:px-1">
                    {t('facility.cleaningMonth.employee')}
                  </th>
                  {days.map((date) => (
                    <th
                      key={date}
                      className="min-w-7 border-b px-0.5 py-1 text-center font-mono font-medium print:min-w-0"
                    >
                      {date.slice(8)}
                    </th>
                  ))}
                  {(['photos', 'good', 'fair', 'poor', 'unrated', 'score'] as const).map((key) => (
                    <th
                      key={key}
                      className="border-b px-1.5 py-1 text-right font-semibold whitespace-nowrap"
                    >
                      {t(`facility.cleaningMonth.columns.${key}`)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => {
                  const score = scoreOf(row);
                  return (
                    <tr key={row.userId}>
                      <th
                        scope="row"
                        className="sticky left-0 z-[1] truncate border-b bg-card px-3 py-1.5 text-left font-medium print:px-1"
                      >
                        {row.fullName}
                      </th>
                      {days.map((date) => {
                        const cell = cells.get(`${row.userId}:${date}`);
                        const grade = cell ? gradeOf(cell) : null;
                        return (
                          <td key={date} className="border-b px-0.5 py-1 text-center">
                            {cell ? (
                              <span
                                className={cn(
                                  'mx-auto grid size-6 place-items-center rounded-md font-semibold print:size-auto',
                                  grade ? GRADE_TONE[grade] : 'text-muted-foreground',
                                )}
                                title={t('facility.cleaningMonth.cellHint', {
                                  date,
                                  photos: cell.photos,
                                  good: cell.good,
                                  fair: cell.fair,
                                  poor: cell.poor,
                                })}
                              >
                                {grade ? t(`facility.cleaningMonth.letters.${grade}`) : cell.photos}
                              </span>
                            ) : null}
                          </td>
                        );
                      })}
                      <td className="border-b px-1.5 py-1 text-right font-mono">{row.photos}</td>
                      <td className="border-b px-1.5 py-1 text-right font-mono">{row.good}</td>
                      <td className="border-b px-1.5 py-1 text-right font-mono">{row.fair}</td>
                      <td className="border-b px-1.5 py-1 text-right font-mono">{row.poor}</td>
                      <td className="border-b px-1.5 py-1 text-right font-mono">{row.unrated}</td>
                      <td className="border-b px-1.5 py-1 text-right font-mono font-semibold">
                        {score === null ? t('common.none') : `${score}%`}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </ListCard>
      <p className="mt-2 text-xs text-muted-foreground print:text-foreground">
        {t('facility.cleaningMonth.legend')}
      </p>
    </div>
  );
}
