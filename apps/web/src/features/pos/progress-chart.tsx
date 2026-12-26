import { Decimal } from '@tugeel/shared/money';
import { useTranslation } from 'react-i18next';
import { EChart } from '@/components/chart/echart';
import { escapeHtml, plottedNumber, useShortAmount } from '@/features/reports/chart-format';
import { weekdayOf } from '@/lib/calendar';
import { formatTugrik } from '@/lib/money';
import type { SalesProgress } from './progress-api';
import { shareOf, tillColor, tillSlot } from './progress-format';

const HEIGHT = 300;
/** Above this many columns a total over each would run into the next one. */
const LABELLED_COLUMNS = 16;
/** By `weekdayOf`: Monday first. */
const WEEKDAYS = ['0', '1', '2', '3', '4', '5', '6'] as const;

const sumOf = (values: readonly string[]) =>
  values.reduce((sum, value) => sum.plus(value), new Decimal(0));

/**
 * Each till's net sales stacked by hour or day, so a column's height is the whole store's: the
 * period's total with each till's share over it, the finished days' average as a dashed line.
 */
export function TillSalesChart({ view, label }: { view: SalesProgress; label: string }) {
  const { t } = useTranslation();
  const short = useShortAmount();
  const byHour = view.period === 'TODAY';
  const weekday = (day: string) => t(`pos.progress.weekdays.${WEEKDAYS[weekdayOf(day)] ?? '0'}`);
  const pointName = (point: string) =>
    byHour ? `${point}:00` : `${point.replaceAll('-', '.')}, ${weekday(point)}`;
  const axisName = (point: string) => {
    if (byHour) return point;
    if (view.period !== 'WEEK') return point.slice(-2);
    return `${point.slice(5).replace('-', '.')}\n${weekday(point)}`;
  };
  const totals = view.points.map((_, at) => sumOf(view.tills.map((till) => till.nets[at] ?? '0')));
  const total = sumOf(view.tills.map((till) => till.net));
  // Today is still selling: only whole days make the average.
  const whole = byHour ? [] : view.period === 'LAST_MONTH' ? totals : totals.slice(0, -1);
  const average =
    whole.length === 0
      ? null
      : Decimal.sum(...whole)
          .div(whole.length)
          .toDecimalPlaces(0);
  const best = totals.reduce((top, value, at) => (value.gt(totals[top] ?? 0) ? at : top), 0);
  const topTill = (at: number) =>
    view.tills.findLastIndex((till) => new Decimal(till.nets[at] ?? 0).gt(0));
  return (
    <div className="flex flex-col gap-5">
      <dl className="flex flex-wrap items-end gap-x-10 gap-y-4">
        <div>
          <dt className="text-xs text-muted-foreground">{t('pos.progress.totalSales')}</dt>
          <dd className="font-mono text-[1.75rem] leading-tight font-semibold tracking-tight">
            {formatTugrik(total.toFixed(2))}
          </dd>
        </div>
        {view.tills.map((till, index) => (
          <div key={till.tillId}>
            <dt className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <span
                aria-hidden
                className="size-2.5 rounded-[3px]"
                style={{ background: tillColor(index) }}
              />
              {till.name}
            </dt>
            <dd className="font-mono text-base font-semibold">
              {formatTugrik(till.net)}
              {view.tills.length > 1 && total.gt(0) ? (
                <span className="ml-2 text-sm font-normal text-muted-foreground">
                  {shareOf(till.net, total)}
                </span>
              ) : null}
            </dd>
          </div>
        ))}
        {average !== null ? (
          <div>
            <dt className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <span aria-hidden className="w-4 border-t-2 border-dashed border-muted-foreground" />
              {t('pos.progress.average')}
            </dt>
            <dd className="font-mono text-base font-semibold">
              {formatTugrik(average.toFixed(2))}
            </dd>
          </div>
        ) : null}
        {totals[best]?.gt(0) ? (
          <div>
            <dt className="text-xs text-muted-foreground">
              {t(byHour ? 'pos.progress.bestHour' : 'pos.progress.bestDay')}
            </dt>
            <dd className="font-mono text-base font-semibold">
              {formatTugrik(totals[best].toFixed(2))}
              <span className="ml-2 font-sans text-sm font-normal text-muted-foreground">
                {pointName(view.points[best] ?? '')}
              </span>
            </dd>
          </div>
        ) : null}
      </dl>
      <EChart
        label={label}
        height={HEIGHT}
        option={(colors) => ({
          grid: { left: 4, right: 4, top: 24, bottom: 4, containLabel: true },
          tooltip: {
            trigger: 'axis',
            axisPointer: { type: 'shadow' },
            backgroundColor: colors.surface,
            borderColor: colors.grid,
            textStyle: { color: colors.foreground, fontSize: 13 },
            formatter: (items: { dataIndex: number }[]) => {
              const at = items[0]?.dataIndex ?? -1;
              const point = view.points[at];
              if (point === undefined) return '';
              const line = (name: string, value: string, mark = '') =>
                `<div style="display:flex;justify-content:space-between;gap:24px"><span>${mark}${escapeHtml(name)}</span><b>${escapeHtml(value)}</b></div>`;
              return [
                `<b>${escapeHtml(pointName(point))}</b>`,
                ...view.tills.map((till, index) =>
                  line(
                    till.name,
                    formatTugrik(till.nets[at] ?? '0'),
                    `<span style="display:inline-block;width:10px;height:10px;border-radius:3px;margin-right:6px;background:${colors.series[tillSlot(index)]}"></span>`,
                  ),
                ),
                ...(view.tills.length > 1
                  ? [line(t('pos.progress.total'), formatTugrik(totals[at]?.toFixed(2) ?? '0'))]
                  : []),
              ].join('');
            },
          },
          xAxis: {
            type: 'category',
            data: view.points.map(axisName),
            axisLine: { lineStyle: { color: colors.grid } },
            axisTick: { show: false },
            axisLabel: { color: colors.muted, fontSize: 12, lineHeight: 16 },
          },
          yAxis: {
            type: 'value',
            splitNumber: 4,
            axisLabel: { color: colors.muted, fontSize: 12, formatter: short },
            splitLine: { lineStyle: { color: colors.grid } },
          },
          series: [
            ...view.tills.map((till, index) => ({
              id: `till${till.tillId}`,
              name: till.name,
              type: 'bar',
              stack: 'tills',
              barMaxWidth: 40,
              barCategoryGap: '35%',
              itemStyle: {
                color: colors.series[tillSlot(index)],
                borderColor: colors.surface,
                borderWidth: 1,
              },
              data: till.nets.map((net, at) => ({
                value: plottedNumber(net),
                itemStyle: { borderRadius: topTill(at) === index ? [5, 5, 0, 0] : 0 },
              })),
            })),
            {
              // Draws nothing of its own: it carries the totals over the columns and the average.
              id: 'total',
              type: 'line',
              silent: true,
              symbol: 'circle',
              symbolSize: 2,
              lineStyle: { opacity: 0 },
              itemStyle: { color: 'transparent' },
              label: {
                show: view.points.length <= LABELLED_COLUMNS,
                position: 'top',
                color: colors.foreground,
                fontSize: 12,
                fontWeight: 600,
                backgroundColor: colors.surface,
                padding: [1, 4],
                formatter: ({ value }: { value: number }) => (value > 0 ? short(value) : ''),
              },
              data: totals.map((value) => plottedNumber(value.toFixed(2))),
              markLine:
                average === null
                  ? { data: [] }
                  : {
                      silent: true,
                      z: 1,
                      symbol: 'none',
                      label: { show: false },
                      lineStyle: { color: colors.muted, type: 'dashed', width: 1.5 },
                      data: [{ yAxis: plottedNumber(average.toFixed(2)) }],
                    },
            },
          ],
        })}
      >
        <ul>
          {view.points.map((point, at) => (
            <li key={point}>
              {`${pointName(point)}: ${view.tills
                .map((till) => `${till.name} ${formatTugrik(till.nets[at] ?? '0')}`)
                .join(', ')}`}
            </li>
          ))}
        </ul>
      </EChart>
    </div>
  );
}
