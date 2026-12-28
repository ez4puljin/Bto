import { Decimal } from '@tugeel/shared/money';
import { useTranslation } from 'react-i18next';
import { EChart } from '@/components/chart/echart';
import { weekdayOf } from '@/lib/calendar';
import { formatTugrik } from '@/lib/money';
import { escapeHtml, plottedNumber, useShortAmount } from './chart-format';
import type { WarehouseProgress, WarehouseProgressWarehouse } from './warehouse-progress-api';
import { slotColor } from './warehouse-progress-logic';

const HEIGHT = 280;
/** By `weekdayOf`: Monday first. */
const WEEKDAYS = ['0', '1', '2', '3', '4', '5', '6'] as const;

const sumOf = (values: readonly (string | null | undefined)[]) =>
  values.reduce<Decimal>((sum, value) => sum.plus(value ?? 0), new Decimal(0));

/** The shown warehouses stacked by day or hour, the period before as a dashed line over them. */
export function WarehouseSalesChart(props: {
  view: WarehouseProgress;
  shown: readonly WarehouseProgressWarehouse[];
  slots: Map<number, number>;
}) {
  const { t } = useTranslation();
  const short = useShortAmount();
  const { view, shown, slots } = props;
  const byHour = view.period === 'TODAY';
  const weekday = (day: string) => t(`pos.progress.weekdays.${WEEKDAYS[weekdayOf(day)] ?? '0'}`);
  const pointName = (point: string) =>
    byHour ? `${point}:00` : `${point.replaceAll('-', '.')}, ${weekday(point)}`;
  const axisName = (point: string) => {
    if (byHour) return point;
    if (view.period !== 'WEEK') return point.slice(-2);
    return `${point.slice(5).replace('-', '.')}\n${weekday(point)}`;
  };
  const totals = view.points.map((_, at) => sumOf(shown.map((row) => row.sold[at])));
  // Null where Bto has no such day: the line stops instead of falling to nothing.
  const earlier = view.points.map((_, at) =>
    shown.some((row) => row.previousSold[at] == null)
      ? null
      : sumOf(shown.map((row) => row.previousSold[at])).toFixed(2),
  );
  const compared = earlier.some((value) => value !== null);
  const label = t('reports.warehouseProgress.chart');
  const earlierName = t('reports.warehouseProgress.earlierLine');
  return (
    <div className="flex flex-col gap-3">
      <ul className="flex flex-wrap gap-x-5 gap-y-1.5 text-xs text-muted-foreground">
        {shown.map((row) => (
          <li key={row.id} className="flex items-center gap-1.5">
            <span
              aria-hidden
              className="size-2.5 rounded-[3px]"
              style={{ background: slotColor(slots.get(row.id)) }}
            />
            {row.name}
          </li>
        ))}
        {compared ? (
          <li className="flex items-center gap-1.5">
            <span aria-hidden className="w-4 border-t-2 border-dashed border-muted-foreground" />
            {earlierName}
          </li>
        ) : null}
      </ul>
      <EChart
        // Another set of warehouses is another chart: the drawing keeps the series it once had.
        key={shown.map((row) => row.id).join('-')}
        label={label}
        height={HEIGHT}
        option={(colors) => ({
          grid: { left: 4, right: 4, top: 16, bottom: 4, containLabel: true },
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
              const before = earlier[at] ?? null;
              return [
                `<b>${escapeHtml(pointName(point))}</b>`,
                ...shown.map((row) =>
                  line(
                    row.name,
                    formatTugrik(row.sold[at] ?? '0'),
                    `<span style="display:inline-block;width:10px;height:10px;border-radius:3px;margin-right:6px;background:${colors.series[slots.get(row.id) ?? 0]}"></span>`,
                  ),
                ),
                ...(shown.length > 1
                  ? [line(t('pos.progress.total'), formatTugrik(totals[at]?.toFixed(2) ?? '0'))]
                  : []),
                ...(before === null ? [] : [line(earlierName, formatTugrik(before))]),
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
            ...shown.map((row) => ({
              id: `warehouse${row.id}`,
              name: row.name,
              type: 'bar',
              stack: 'warehouses',
              barMaxWidth: 40,
              barCategoryGap: '35%',
              itemStyle: {
                color: colors.series[slots.get(row.id) ?? 0],
                borderColor: colors.surface,
                borderWidth: 1,
              },
              data: row.sold.map(plottedNumber),
            })),
            {
              id: 'earlier',
              name: earlierName,
              type: 'line',
              symbol: 'circle',
              symbolSize: 5,
              itemStyle: { color: colors.muted },
              lineStyle: { color: colors.muted, type: 'dashed', width: 2 },
              data: earlier.map((value) => (value === null ? null : plottedNumber(value))),
            },
          ],
        })}
      >
        <ul>
          {view.points.map((point, at) => (
            <li key={point}>
              {`${pointName(point)}: ${shown
                .map((row) => `${row.name} ${formatTugrik(row.sold[at] ?? '0')}`)
                .join(', ')}`}
            </li>
          ))}
        </ul>
      </EChart>
    </div>
  );
}
