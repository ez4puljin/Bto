import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ChartColors } from '@/components/chart/chart-colors';
import { EChart } from '@/components/chart/echart';
import { NativeSelect } from '@/components/native-select';
import { ProblemAlert } from '@/components/problem-alert';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { formatUbMinute } from '@/lib/dayjs';
import { problemFromError } from '@/lib/problem';
import { type MarketingUsage, type MarketingUsageTotals, useMarketingUsage } from './api';

const PERIODS = [7, 30, 90] as const;
type ImageQualityName = 'low' | 'medium' | 'high';

const AXIS = (colors: ChartColors) => ({
  axisLine: { lineStyle: { color: colors.grid } },
  axisTick: { show: false },
  axisLabel: { color: colors.muted, fontSize: 11 },
  splitLine: { lineStyle: { color: colors.grid, type: 'dashed' as const } },
});

/** «$0.0630» — the estimated cost, to the cent once it passes a dollar. */
function usd(value: string): string {
  const amount = Number(value);
  return `$${amount >= 1 ? amount.toFixed(2) : amount.toFixed(3)}`;
}

/**
 * «Маркетингийн зураг → Хэрэглээ» (ADR-0262): the pictures made today, this month and over a period,
 * by day on a chart, by person and by skill, and the latest thirty, with the estimated cost.
 */
export function UsageTab() {
  const { t } = useTranslation();
  const [days, setDays] = useState<(typeof PERIODS)[number]>(30);
  const usage = useMarketingUsage(days);
  const data = usage.data;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">{t('marketing.usage.costNote')}</p>
        <NativeSelect
          aria-label={t('marketing.usage.period')}
          variant="filter"
          active
          value={days}
          onChange={(event) => setDays(Number(event.target.value) as (typeof PERIODS)[number])}
        >
          {PERIODS.map((period) => (
            <option key={period} value={period}>
              {t('marketing.usage.lastDays', { count: period })}
            </option>
          ))}
        </NativeSelect>
      </div>
      <ProblemAlert problem={problemFromError(usage.error)} onRetry={usage.refetch} />
      {data ? <UsageBody data={data} /> : null}
    </div>
  );
}

function UsageBody({ data }: { data: MarketingUsage }) {
  const { t } = useTranslation();
  const done = t('marketing.usage.done');
  const failed = t('marketing.usage.failed');
  const cost = t('marketing.usage.cost');
  return (
    <>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(14rem,1fr))] gap-4">
        <TotalsTile title={t('marketing.usage.today')} totals={data.today} />
        <TotalsTile title={t('marketing.usage.month')} totals={data.month} />
        <TotalsTile
          title={t('marketing.usage.lastDays', { count: data.days })}
          totals={data.period}
        />
      </div>
      <Card>
        <CardHeader>
          <CardTitle>{t('marketing.usage.byDay')}</CardTitle>
        </CardHeader>
        <CardContent>
          <EChart
            label={t('marketing.usage.byDay')}
            height={260}
            option={(colors) => ({
              tooltip: { trigger: 'axis' },
              legend: { data: [done, failed, cost], textStyle: { color: colors.muted } },
              grid: { left: 40, right: 50, top: 36, bottom: 28 },
              xAxis: {
                type: 'category',
                data: data.byDay.map((day) => day.date.slice(5)),
                ...AXIS(colors),
                splitLine: { show: false },
              },
              yAxis: [
                { type: 'value', minInterval: 1, ...AXIS(colors), axisLine: { show: false } },
                {
                  type: 'value',
                  ...AXIS(colors),
                  axisLine: { show: false },
                  splitLine: { show: false },
                  axisLabel: { color: colors.muted, fontSize: 11, formatter: '${value}' },
                },
              ],
              series: [
                {
                  name: done,
                  type: 'bar',
                  stack: 'pictures',
                  barMaxWidth: 22,
                  itemStyle: { color: colors.good },
                  data: data.byDay.map((day) => day.done),
                },
                {
                  name: failed,
                  type: 'bar',
                  stack: 'pictures',
                  barMaxWidth: 22,
                  itemStyle: { color: colors.bad, borderRadius: [4, 4, 0, 0] },
                  data: data.byDay.map((day) => day.failed),
                },
                {
                  name: cost,
                  type: 'line',
                  yAxisIndex: 1,
                  smooth: true,
                  symbol: 'circle',
                  symbolSize: 6,
                  lineStyle: { width: 2.5, color: colors.series[0] },
                  itemStyle: { color: colors.series[0] },
                  data: data.byDay.map((day) => Number(day.costUsd)),
                },
              ],
            })}
          >
            <table>
              <tbody>
                {data.byDay.map((day) => (
                  <tr key={day.date}>
                    <td>{day.date}</td>
                    <td>{day.done}</td>
                    <td>{day.failed}</td>
                    <td>{usd(day.costUsd)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </EChart>
        </CardContent>
      </Card>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>{t('marketing.usage.byUser')}</CardTitle>
          </CardHeader>
          <CardContent>
            <BreakdownTable
              first={t('marketing.usage.person')}
              rows={data.byUser.map((row) => ({
                key: String(row.userId ?? 0),
                name: row.name ?? t('marketing.usage.unknown'),
                totals: row,
              }))}
            />
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>{t('marketing.usage.bySkill')}</CardTitle>
          </CardHeader>
          <CardContent>
            <BreakdownTable
              first={t('marketing.usage.skill')}
              rows={data.bySkill.map((row) => ({
                key: row.skillId,
                name: row.title ?? row.skillId,
                totals: row,
              }))}
            />
          </CardContent>
        </Card>
      </div>
      <Card>
        <CardHeader>
          <CardTitle>{t('marketing.usage.recent')}</CardTitle>
        </CardHeader>
        <CardContent>
          {data.recent.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('marketing.usage.none')}</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('marketing.usage.when')}</TableHead>
                  <TableHead>{t('marketing.usage.person')}</TableHead>
                  <TableHead>{t('marketing.usage.skill')}</TableHead>
                  <TableHead>{t('marketing.usage.quality')}</TableHead>
                  <TableHead>{t('marketing.usage.status')}</TableHead>
                  <TableHead className="text-right">{cost}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.recent.map((row) => (
                  <TableRow key={row.id}>
                    <TableCell className="whitespace-nowrap tabular-nums">
                      {formatUbMinute(row.at)}
                    </TableCell>
                    <TableCell>{row.userName ?? t('marketing.usage.unknown')}</TableCell>
                    <TableCell>{row.title ?? row.skillId}</TableCell>
                    <TableCell>
                      {t(`aiSettings.image.qualities.${row.quality as ImageQualityName}`)}
                    </TableCell>
                    <TableCell>
                      <Badge
                        variant={
                          row.status === 'FAILED'
                            ? 'destructive'
                            : row.status === 'DONE'
                              ? 'secondary'
                              : 'outline'
                        }
                      >
                        {t(`marketing.usage.statuses.${row.status}`)}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {row.costUsd === null ? '' : usd(row.costUsd)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </>
  );
}

function TotalsTile({ title, totals }: { title: string; totals: MarketingUsageTotals }) {
  const { t } = useTranslation();
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-sm font-medium text-muted-foreground">{title}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-1">
        <p className="text-3xl font-semibold tabular-nums">{totals.pictures}</p>
        <p className="text-sm text-muted-foreground">
          {t('marketing.usage.tile', {
            done: totals.done,
            failed: totals.failed,
            cost: usd(totals.costUsd),
          })}
        </p>
      </CardContent>
    </Card>
  );
}

function BreakdownTable(props: {
  first: string;
  rows: { key: string; name: string; totals: MarketingUsageTotals }[];
}) {
  const { t } = useTranslation();
  if (props.rows.length === 0) {
    return <p className="text-sm text-muted-foreground">{t('marketing.usage.none')}</p>;
  }
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>{props.first}</TableHead>
          <TableHead className="text-right">{t('marketing.usage.pictures')}</TableHead>
          <TableHead className="text-right">{t('marketing.usage.failed')}</TableHead>
          <TableHead className="text-right">{t('marketing.usage.cost')}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {props.rows.map((row) => (
          <TableRow key={row.key}>
            <TableCell>{row.name}</TableCell>
            <TableCell className="text-right tabular-nums">{row.totals.pictures}</TableCell>
            <TableCell className="text-right tabular-nums">{row.totals.failed}</TableCell>
            <TableCell className="text-right tabular-nums">{usd(row.totals.costUsd)}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
