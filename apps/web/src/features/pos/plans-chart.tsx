import type { SalesPlanUnit } from '@tugeel/shared/pos';
import { useTranslation } from 'react-i18next';
import {
  Bar,
  CartesianGrid,
  ComposedChart,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { plottedNumber, useShortAmount } from '@/features/reports/chart-format';
import { formatTugrik } from '@/lib/money';
import type { SalesPlanPoint } from './plans-api';

const AXIS_TICK = { fill: 'var(--muted-foreground)', fontSize: 12 };
const GRID = 'var(--border)';
const HEIGHT = 280;
/** A plan's column beside what was sold: a quiet grey, the target rather than a second result. */
const PLAN_FILL = 'color-mix(in srgb, var(--muted-foreground) 45%, transparent)';
const dotted = (period: string) => period.replaceAll('-', '.');

/**
 * What was sold against the approved plan, by day, month or year: by day the plan is a dashed line
 * over its days, by month and year a column beside the sales.
 */
export function SalesPlanChart(props: {
  label: string;
  unit: SalesPlanUnit;
  points: readonly SalesPlanPoint[];
}) {
  const { t } = useTranslation();
  const shortAmount = useShortAmount();
  const sold = t('pos.plans.chart.sold');
  const plan = t('pos.plans.chart.plan');
  const byDay = props.unit === 'DAY';
  const planned = props.points.some((point) => point.plan !== null);
  const data = props.points.map((point) => ({
    period: point.period,
    net: plottedNumber(point.net),
    plan: point.plan === null ? null : plottedNumber(point.plan),
    point,
  }));
  return (
    <figure aria-label={props.label} className="m-0">
      <div aria-hidden style={{ height: HEIGHT }} className="w-full">
        <ResponsiveContainer
          width="100%"
          height={HEIGHT}
          initialDimension={{ width: 640, height: HEIGHT }}
        >
          <ComposedChart data={data} barGap={2} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
            <CartesianGrid stroke={GRID} vertical={false} />
            <XAxis
              dataKey="period"
              tick={AXIS_TICK}
              tickLine={false}
              axisLine={{ stroke: GRID }}
              tickFormatter={(value: string) => (props.unit === 'YEAR' ? value : value.slice(-2))}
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
                const row = payload?.[0]?.payload as (typeof data)[number] | undefined;
                return active && row ? (
                  <div className="rounded-lg bg-popover px-3 py-2 text-xs text-popover-foreground shadow-popover ring-1 ring-black/[0.06]">
                    <p className="mb-1 font-semibold">{dotted(row.period)}</p>
                    <p className="flex justify-between gap-4">
                      <span className="text-muted-foreground">{sold}</span>
                      <span className="font-mono">{formatTugrik(row.point.net)}</span>
                    </p>
                    {row.point.plan !== null ? (
                      <p className="flex justify-between gap-4">
                        <span className="text-muted-foreground">{plan}</span>
                        <span className="font-mono">{formatTugrik(row.point.plan)}</span>
                      </p>
                    ) : null}
                  </div>
                ) : null;
              }}
            />
            <Bar
              dataKey="net"
              name={sold}
              fill="var(--chart-1)"
              radius={[4, 4, 0, 0]}
              maxBarSize={24}
              isAnimationActive={false}
            />
            {byDay ? (
              <Line
                type="linear"
                dataKey="plan"
                name={plan}
                stroke="var(--muted-foreground)"
                strokeDasharray="6 4"
                strokeWidth={1.5}
                dot={false}
                isAnimationActive={false}
              />
            ) : (
              <Bar
                dataKey="plan"
                name={plan}
                fill={PLAN_FILL}
                radius={[4, 4, 0, 0]}
                maxBarSize={24}
                isAnimationActive={false}
              />
            )}
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      <div
        aria-hidden
        className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted-foreground"
      >
        <span className="inline-flex items-center gap-1.5">
          <span className="size-2.5 rounded-[3px] bg-[var(--chart-1)]" />
          {sold}
        </span>
        {planned ? (
          <span className="inline-flex items-center gap-1.5">
            {byDay ? (
              <svg width="18" height="6" className="shrink-0">
                <line
                  x1="0"
                  y1="3"
                  x2="18"
                  y2="3"
                  stroke="var(--muted-foreground)"
                  strokeWidth="1.5"
                  strokeDasharray="6 4"
                />
              </svg>
            ) : (
              <span className="size-2.5 rounded-[3px]" style={{ background: PLAN_FILL }} />
            )}
            {byDay ? t('pos.plans.chart.dayPlan') : plan}
          </span>
        ) : null}
      </div>
      <ul className="sr-only">
        {props.points.map((point) => (
          <li key={point.period}>
            {`${dotted(point.period)}: ${sold} ${formatTugrik(point.net)}`}
            {point.plan === null ? '' : `, ${plan} ${formatTugrik(point.plan)}`}
          </li>
        ))}
      </ul>
    </figure>
  );
}
