import { Decimal } from '@tugeel/shared/money';
import { useTranslation } from 'react-i18next';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { plottedNumber, useShortAmount } from '@/features/reports/chart-format';
import { formatTugrik } from '@/lib/money';
import type { SalesProgress } from './progress-api';

const AXIS_TICK = { fill: 'var(--muted-foreground)', fontSize: 12 };
const GRID = 'var(--border)';
const HEIGHT = 280;
/** A till keeps its colour by its place in the list; more than five share the last. */
const COLORS = ['--chart-1', '--chart-3', '--chart-2', '--chart-4', '--chart-5'] as const;
const colorOf = (index: number) => `var(${COLORS[Math.min(index, COLORS.length - 1)]})`;

/** Each till's net sales stacked by hour or day, so a column's height is the whole store's. */
export function TillSalesChart({ view, label }: { view: SalesProgress; label: string }) {
  const { t } = useTranslation();
  const shortAmount = useShortAmount();
  const byHour = view.period === 'TODAY';
  const pointName = (point: string) => (byHour ? `${point}:00` : point.replaceAll('-', '.'));
  const data = view.points.map((point, at) => ({
    point,
    at,
    ...Object.fromEntries(
      view.tills.map((till) => [`till${till.tillId}`, plottedNumber(till.nets[at])]),
    ),
  }));
  const totalAt = (at: number) =>
    view.tills.reduce((sum, till) => sum.plus(till.nets[at] ?? 0), new Decimal(0)).toFixed(2);
  return (
    <figure aria-label={label} className="m-0">
      <ul className="mb-3 flex flex-wrap gap-x-8 gap-y-2">
        {view.tills.map((till, index) => (
          <li key={till.tillId} className="flex flex-col">
            <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
              <span
                aria-hidden
                className="size-2.5 rounded-[3px]"
                style={{ background: colorOf(index) }}
              />
              {till.name}
            </span>
            <span className="font-mono text-lg font-semibold">{formatTugrik(till.net)}</span>
          </li>
        ))}
      </ul>
      <div aria-hidden style={{ height: HEIGHT }} className="w-full">
        <ResponsiveContainer
          width="100%"
          height={HEIGHT}
          initialDimension={{ width: 640, height: HEIGHT }}
        >
          <BarChart
            data={data}
            stackOffset="sign"
            margin={{ top: 8, right: 8, bottom: 0, left: 0 }}
          >
            <CartesianGrid stroke={GRID} vertical={false} />
            <XAxis
              dataKey="point"
              tick={AXIS_TICK}
              tickLine={false}
              axisLine={{ stroke: GRID }}
              tickFormatter={(value: string) =>
                view.period === 'WEEK' ? value.slice(5).replace('-', '.') : value.slice(-2)
              }
            />
            <YAxis
              tick={AXIS_TICK}
              tickLine={false}
              axisLine={false}
              width={80}
              tickFormatter={shortAmount}
            />
            <Tooltip
              cursor={{ fill: 'var(--accent)' }}
              content={({ active, payload }) => {
                const row = payload?.[0]?.payload as { point: string; at: number } | undefined;
                return active && row ? (
                  <div className="rounded-lg bg-popover px-3 py-2 text-xs text-popover-foreground shadow-popover ring-1 ring-black/[0.06]">
                    <p className="mb-1 font-semibold">{pointName(row.point)}</p>
                    {view.tills.map((till) => (
                      <p key={till.tillId} className="flex justify-between gap-4">
                        <span className="text-muted-foreground">{till.name}</span>
                        <span className="font-mono">{formatTugrik(till.nets[row.at] ?? '0')}</span>
                      </p>
                    ))}
                    {view.tills.length > 1 ? (
                      <p className="mt-1 flex justify-between gap-4 border-t pt-1 font-medium">
                        <span>{t('pos.progress.total')}</span>
                        <span className="font-mono">{formatTugrik(totalAt(row.at))}</span>
                      </p>
                    ) : null}
                  </div>
                ) : null;
              }}
            />
            {view.tills.map((till, index) => (
              <Bar
                key={till.tillId}
                dataKey={`till${till.tillId}`}
                stackId="tills"
                name={till.name}
                fill={colorOf(index)}
                stroke="var(--card)"
                strokeWidth={1}
                radius={2}
                maxBarSize={32}
                isAnimationActive={false}
              />
            ))}
          </BarChart>
        </ResponsiveContainer>
      </div>
      <ul className="sr-only">
        {view.points.map((point, at) => (
          <li key={point}>
            {`${pointName(point)}: ${view.tills
              .map((till) => `${till.name} ${formatTugrik(till.nets[at] ?? '0')}`)
              .join(', ')}`}
          </li>
        ))}
      </ul>
    </figure>
  );
}
