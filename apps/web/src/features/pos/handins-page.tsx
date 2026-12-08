import { Decimal } from '@tugeel/shared/money';
import { businessDate, daysInMonth } from '@tugeel/shared/time';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { useHasPermission } from '@/app/auth-context';
import { MonthInput } from '@/components/date-input';
import { NativeSelect } from '@/components/native-select';
import { PageHeader } from '@/components/page-header';
import { ProblemAlert } from '@/components/problem-alert';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useMoneyAccounts } from '@/features/finance/api';
import { useShortAmount } from '@/features/reports/chart-format';
import { formatCount, formatTugrik } from '@/lib/money';
import { problemFromError } from '@/lib/problem';
import { useSetParam } from '@/lib/search-params';
import { toast } from '@/lib/toast';
import { DifferenceText } from './handins-panel';
import {
  HANDIN_KINDS,
  type HandinMonth,
  useHandinMonth,
  useHandinMutations,
  useHandinTills,
} from './handins-api';

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const COLORS = [
  'var(--chart-1)',
  'var(--chart-2)',
  'var(--chart-3)',
  'var(--chart-4)',
  'var(--chart-5)',
];
const AXIS_TICK = { fill: 'var(--muted-foreground)', fontSize: 12 };
const GRID = 'var(--border)';
/** Chart geometry from a NUMERIC string, never arithmetic. */
const plotted = (value: string) => new Decimal(value).toNumber();

/**
 * «Кассын тайлан» (ADR-0310, owner 2026-12-09): a month of the supermarket's tills — the sales,
 * the days worked, what each till handed in against what it sold and the month's difference, the
 * cashiers' days, and the charts: twelve months by till, the month's days by till.
 */
export function PosHandinsPage() {
  const { t } = useTranslation();
  const [params] = useSearchParams();
  const setParam = useSetParam();
  const monthParam = params.get('month') ?? '';
  const month = MONTH.test(monthParam) ? monthParam : businessDate().slice(0, 7);
  const data = useHandinMonth(month);
  const report = data.data;
  const canManage = useHasPermission('pos.manage');
  return (
    <div>
      <PageHeader
        title={t('pos.handins.page.title')}
        description={t('pos.handins.page.description')}
        actions={
          <MonthInput
            aria-label={t('pos.handins.page.month')}
            className="w-40"
            value={month}
            max={businessDate().slice(0, 7)}
            onChange={(value) => setParam('month', value)}
          />
        }
      />
      <div className="flex flex-col gap-4">
        <ProblemAlert problem={problemFromError(data.error)} onRetry={data.refetch} />
        {report ? <Kpis report={report} /> : null}
        {report ? <TillTable report={report} /> : null}
        {report ? (
          <div className="grid gap-4 xl:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle>{t('pos.handins.page.monthsChart')}</CardTitle>
              </CardHeader>
              <CardContent>
                <TillBars
                  label={t('pos.handins.page.monthsChart')}
                  report={report}
                  points={report.months.map((row) => ({
                    x: row.month,
                    tillId: row.tillId,
                    total: row.total,
                  }))}
                  tick={(value) => value.slice(2)}
                />
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle>{t('pos.handins.page.daysChart')}</CardTitle>
              </CardHeader>
              <CardContent>
                <TillBars
                  label={t('pos.handins.page.daysChart')}
                  report={report}
                  points={report.daily.map((row) => ({
                    x: row.day,
                    tillId: row.tillId,
                    total: row.total,
                  }))}
                  tick={(value) => value.slice(8)}
                />
              </CardContent>
            </Card>
          </div>
        ) : null}
        {report ? <CashierTable report={report} /> : null}
        {canManage ? <TransferAccounts /> : null}
      </div>
    </div>
  );
}

function Kpis({ report }: { report: HandinMonth }) {
  const { t } = useTranslation();
  const perDay =
    report.daysWorked > 0
      ? new Decimal(report.salesTotal).div(report.daysWorked).toDecimalPlaces(0).toFixed(2)
      : '0';
  const tiles = [
    { key: 'sales', label: t('pos.handins.page.sales'), value: formatTugrik(report.salesTotal) },
    {
      key: 'count',
      label: t('pos.handins.page.salesCount'),
      value: formatCount(report.salesCount),
    },
    {
      key: 'days',
      label: t('pos.handins.page.daysWorked'),
      value: t('pos.handins.page.daysOf', {
        days: report.daysWorked,
        of: daysInMonth(report.month),
      }),
    },
    { key: 'perDay', label: t('pos.handins.page.perDay'), value: formatTugrik(perDay) },
  ];
  return (
    <section
      aria-label={t('pos.handins.page.kpis')}
      className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5"
    >
      {tiles.map((tile) => (
        <div
          key={tile.key}
          className="rounded-xl bg-card px-3 py-2 shadow-card ring-1 ring-black/[0.06]"
        >
          <div className="text-[0.75rem] text-muted-foreground">{tile.label}</div>
          <div className="font-mono text-lg font-semibold tabular-nums">{tile.value}</div>
        </div>
      ))}
      <div className="rounded-xl bg-card px-3 py-2 shadow-card ring-1 ring-black/[0.06]">
        <div className="text-[0.75rem] text-muted-foreground">
          {t('pos.handins.totalDifference')}
        </div>
        <DifferenceText className="text-lg font-semibold" value={report.totals.totalDifference} />
      </div>
    </section>
  );
}

/** Each till's month: days worked, sales, the difference by kind and in all; a row opens its sales. */
function TillTable({ report }: { report: HandinMonth }) {
  const { t } = useTranslation();
  const from = `${report.month}-01`;
  const to = `${report.month}-${String(daysInMonth(report.month)).padStart(2, '0')}`;
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('pos.handins.page.tillsTitle')}</CardTitle>
      </CardHeader>
      <CardContent className="overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t('pos.fields.till')}</TableHead>
              <TableHead className="text-right">{t('pos.handins.page.daysWorked')}</TableHead>
              <TableHead className="text-right">{t('pos.handins.page.sales')}</TableHead>
              {HANDIN_KINDS.map((kind) => (
                <TableHead key={kind} className="text-right">
                  {t('pos.handins.differenceOf', { kind: t(`pos.handins.kinds.${kind}`) })}
                </TableHead>
              ))}
              <TableHead className="text-right">{t('pos.handins.totalDifference')}</TableHead>
              <TableHead className="text-right">{t('pos.handins.page.notEntered')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {report.tills.length === 0 ? (
              <TableRow>
                <TableCell colSpan={9} className="text-muted-foreground">
                  {t('pos.handins.empty')}
                </TableCell>
              </TableRow>
            ) : null}
            {report.tills.map((till) => {
              const missing = HANDIN_KINDS.reduce(
                (sum, kind) => sum + till.totals.missing[kind],
                0,
              );
              return (
                <TableRow key={till.tillId}>
                  <TableCell>
                    <Link
                      className="font-medium underline-offset-4 hover:underline"
                      to={`/pos/sales?from=${from}&to=${to}&tillId=${till.tillId}`}
                    >
                      {till.tillCode}
                      {' · '}
                      {till.tillName}
                    </Link>
                  </TableCell>
                  <TableCell className="text-right font-mono">{till.daysWorked}</TableCell>
                  <TableCell className="text-right font-mono">
                    {formatTugrik(till.salesTotal)}
                  </TableCell>
                  {HANDIN_KINDS.map((kind) => (
                    <TableCell key={kind} className="text-right">
                      <DifferenceText value={till.totals.difference[kind]} />
                    </TableCell>
                  ))}
                  <TableCell className="text-right font-semibold">
                    <DifferenceText value={till.totals.totalDifference} />
                  </TableCell>
                  <TableCell className="text-right font-mono">
                    {missing > 0 ? (
                      <span className="text-warning">{missing}</span>
                    ) : (
                      <span className="text-muted-foreground">{0}</span>
                    )}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
        <p className="mt-2 text-xs text-muted-foreground">{t('pos.handins.page.notEnteredHint')}</p>
      </CardContent>
    </Card>
  );
}

function TillBars(props: {
  label: string;
  report: HandinMonth;
  points: { x: string; tillId: number; total: string }[];
  tick: (value: string) => string;
}) {
  const shortAmount = useShortAmount();
  const tillIds = [...new Set(props.points.map((point) => point.tillId))].sort((a, b) => a - b);
  const nameOf = (tillId: number) => {
    const till = props.report.tillNames.find((row) => row.tillId === tillId);
    return till ? `${till.code} ${till.name}` : String(tillId);
  };
  const xs = [...new Set(props.points.map((point) => point.x))].sort();
  const data = xs.map((x) => {
    const row: Record<string, string | number> = { x };
    for (const point of props.points.filter((entry) => entry.x === x)) {
      row[`t${point.tillId}`] = plotted(point.total);
    }
    return row;
  });
  return (
    <figure aria-label={props.label} className="m-0">
      <div aria-hidden style={{ height: 260 }} className="w-full">
        <ResponsiveContainer
          width="100%"
          height={260}
          initialDimension={{ width: 560, height: 260 }}
        >
          <BarChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
            <CartesianGrid stroke={GRID} vertical={false} />
            <XAxis
              dataKey="x"
              tick={AXIS_TICK}
              tickLine={false}
              axisLine={{ stroke: GRID }}
              tickFormatter={props.tick}
            />
            <YAxis
              tick={AXIS_TICK}
              tickLine={false}
              axisLine={false}
              width={48}
              tickFormatter={shortAmount}
            />
            <Tooltip
              cursor={{ fill: 'var(--accent)' }}
              formatter={(value) => formatTugrik(String(value))}
              contentStyle={{
                background: 'var(--popover)',
                border: 'none',
                borderRadius: 8,
                fontSize: 12,
              }}
            />
            <Legend wrapperStyle={{ fontSize: 12 }} />
            {tillIds.map((tillId, index) => (
              <Bar
                key={tillId}
                dataKey={`t${tillId}`}
                name={nameOf(tillId)}
                stackId="tills"
                fill={COLORS[index % COLORS.length]}
                isAnimationActive={false}
              />
            ))}
          </BarChart>
        </ResponsiveContainer>
      </div>
      <ul className="sr-only">
        {props.points.map((point) => (
          <li key={`${point.x}-${point.tillId}`}>
            {`${point.x} ${nameOf(point.tillId)}: ${formatTugrik(point.total)}`}
          </li>
        ))}
      </ul>
    </figure>
  );
}

function CashierTable({ report }: { report: HandinMonth }) {
  const { t } = useTranslation();
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('pos.handins.page.cashiersTitle')}</CardTitle>
      </CardHeader>
      <CardContent className="overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t('pos.fields.cashier')}</TableHead>
              <TableHead className="text-right">{t('pos.handins.page.daysWorked')}</TableHead>
              <TableHead className="text-right">{t('pos.handins.page.shifts')}</TableHead>
              <TableHead className="text-right">{t('pos.handins.page.salesCount')}</TableHead>
              <TableHead className="text-right">{t('pos.handins.page.sales')}</TableHead>
              <TableHead className="text-right">{t('pos.handins.page.shiftVariance')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {report.cashiers.map((row) => (
              <TableRow key={row.userId}>
                <TableCell>{row.name ?? t('pos.fields.none')}</TableCell>
                <TableCell className="text-right font-mono">{row.daysWorked}</TableCell>
                <TableCell className="text-right font-mono">{row.shifts}</TableCell>
                <TableCell className="text-right font-mono">
                  {formatCount(row.salesCount)}
                </TableCell>
                <TableCell className="text-right font-mono">
                  {formatTugrik(row.salesTotal)}
                </TableCell>
                <TableCell className="text-right">
                  <DifferenceText value={row.variance} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}

/** The bank account each till's transfers arrive in: «Шилжүүлэг» opens its statement of the day. */
function TransferAccounts() {
  const { t } = useTranslation();
  const tills = useHandinTills();
  const accounts = useMoneyAccounts();
  const mutations = useHandinMutations();
  const banks = (accounts.data ?? []).filter(
    (account) => account.kind === 'BANK' && account.status === 'ACTIVE',
  );
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('pos.handins.page.accountsTitle')}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-2">
        <p className="text-sm text-muted-foreground">{t('pos.handins.page.accountsHint')}</p>
        <ProblemAlert problem={problemFromError(mutations.setTransferAccount.error)} />
        {(tills.data ?? []).map((till) => (
          <label key={till.tillId} className="flex flex-wrap items-center gap-2 text-sm">
            <span className="w-40 font-medium">
              {till.code}
              {' · '}
              {till.name}
            </span>
            <NativeSelect
              className="w-80"
              value={till.moneyAccountId ?? ''}
              onChange={(event) =>
                mutations.setTransferAccount.mutate(
                  {
                    tillId: till.tillId,
                    moneyAccountId: Number.parseInt(event.target.value, 10) || null,
                  },
                  { onSuccess: () => toast.success(t('pos.handins.page.accountSaved')) },
                )
              }
            >
              <option value="">{t('pos.handins.page.noAccount')}</option>
              {banks.map((account) => (
                <option key={account.id} value={account.id}>
                  {account.name}
                  {account.bankAccountNo ? ` · ${account.bankAccountNo}` : ''}
                </option>
              ))}
            </NativeSelect>
          </label>
        ))}
      </CardContent>
    </Card>
  );
}
