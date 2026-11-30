import { Decimal } from '@tugeel/shared/money';
import { matchesQuery, queryTerms, searchKeys } from '@tugeel/shared/text';
import dayjs from 'dayjs';
import { ClipboardList, Copy, Info, PackageCheck, Target, TrendingUp } from 'lucide-react';
import { useDeferredValue, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { MonthInput } from '@/components/date-input';
import {
  EmptyState,
  FilterBar,
  ListCard,
  ListTable,
  SearchField,
  SkeletonRows,
  TruncateCell,
} from '@/components/list';
import { PageHeader } from '@/components/page-header';
import { StatCard, StatGrid } from '@/components/stat-card';
import { ProblemAlert } from '@/components/problem-alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  TableBody,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import type { ColumnSpec } from '@/lib/column-layout';
import { BUSINESS_TZ } from '@/lib/dayjs';
import { formatTugrik } from '@/lib/money';
import { problemFromError } from '@/lib/problem';
import { useSetParam } from '@/lib/search-params';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import { cn } from '@/lib/utils';
import { randomUuid } from '@/lib/uuid';
import {
  type PlanFigures,
  type PlanRow,
  usePurchasePlanMonth,
  usePurchasePlanMutations,
} from './plan-api';

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const AMOUNT = /^\d{1,12}(\.\d{1,2})?$/;

const COLUMNS: readonly ColumnSpec[] = [
  { key: 'supplier', kind: 'text', weight: 2, min: 12 },
  { key: 'plan', kind: 'money', width: 11 },
  { key: 'minOrder', kind: 'money', width: 10 },
  { key: 'received', kind: 'money', width: 9 },
  { key: 'ordered', kind: 'money', width: 9 },
  { key: 'total', kind: 'money', width: 9 },
  { key: 'fulfilment', kind: 'text', weight: 1, min: 11 },
];

/** The Ulaanbaatar month today, `YYYY-MM`. */
function thisMonth(): string {
  return dayjs().tz(BUSINESS_TZ).format('YYYY-MM');
}

function previousMonth(month: string): string {
  return dayjs(`${month}-01`).subtract(1, 'month').format('YYYY-MM');
}

/**
 * «Худалдан авалтын төлөвлөгөө» (ADR-0259, owner 2026-11-30): one row per supplier with a plan or a
 * purchase in the month — the plan (typed in place by managers; empty: «Сарын төлөвлөгөө
 * оруулаагүй»), what was received, what is ordered, their sum and the fulfilment as a bar — and
 * the total. «Хуулах» copies last month's plans where none is entered yet.
 */
export function PurchasePlanPage() {
  const { t } = useTranslation();
  const [params] = useSearchParams();
  const setParam = useSetParam();
  const raw = params.get('month');
  const month = raw !== null && MONTH.test(raw) ? raw : thisMonth();
  const [search, setSearch] = useState('');
  const q = useDeferredValue(search.trim());
  const [copying, setCopying] = useState(false);
  const plan = usePurchasePlanMonth({ month });
  const mutations = usePurchasePlanMutations();
  const copy = useAction();
  const data = plan.data;
  const terms = queryTerms(q);
  const rows = (data?.rows ?? []).filter(
    (row) =>
      terms.length === 0 || matchesQuery(searchKeys(row.supplierName, [row.supplierCode]), terms),
  );
  const canEdit = data?.canEdit ?? false;
  const from = previousMonth(month);

  return (
    <div>
      <PageHeader
        title={t('procurement.plan.title')}
        description={t('procurement.plan.intro')}
        actions={
          <>
            <MonthInput
              aria-label={t('procurement.plan.month')}
              className="w-40"
              value={month}
              onChange={(value) => setParam('month', value === thisMonth() ? null : value)}
            />
            {canEdit ? (
              <Button variant="outline" onClick={() => setCopying(true)}>
                <Copy />
                {t('procurement.plan.copy')}
              </Button>
            ) : null}
          </>
        }
      />
      {data ? <PlanSummary totals={data.totals} rows={data.rows} /> : null}
      <FilterBar>
        <SearchField
          aria-label={t('procurement.plan.search')}
          placeholder={t('procurement.plan.search')}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
      </FilterBar>
      <ProblemAlert problem={problemFromError(plan.error)} onRetry={plan.refetch} />
      <ListCard scroll>
        <ListTable columns={COLUMNS}>
          <TableHeader>
            <TableRow>
              <TableHead>{t('procurement.plan.columns.supplier')}</TableHead>
              <TableHead className="text-right">{t('procurement.plan.columns.plan')}</TableHead>
              <TableHead className="text-right" title={t('procurement.plan.minOrderHint')}>
                {t('procurement.plan.columns.minOrder')}
              </TableHead>
              <TableHead className="text-right">{t('procurement.plan.columns.received')}</TableHead>
              <TableHead className="text-right">{t('procurement.plan.columns.ordered')}</TableHead>
              <TableHead className="text-right">{t('procurement.plan.columns.total')}</TableHead>
              <TableHead>{t('procurement.plan.columns.fulfilment')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {plan.isPending ? <SkeletonRows columns={COLUMNS.length} /> : null}
            {rows.map((row) => (
              <TableRow key={row.supplierId}>
                <TruncateCell text={row.supplierName} />
                <TableCell className="py-1 text-right">
                  {canEdit ? (
                    <PlanCell
                      key={`${month}:${row.supplierId}:${row.plan ?? ''}`}
                      month={month}
                      row={row}
                    />
                  ) : row.plan === null ? (
                    <span className="text-xs text-muted-foreground">
                      {t('procurement.plan.noPlan')}
                    </span>
                  ) : (
                    <span className="font-mono">{formatTugrik(row.plan)}</span>
                  )}
                </TableCell>
                <TableCell className="py-1 text-right">
                  {canEdit ? (
                    <PlanCell
                      key={`min:${row.supplierId}:${row.minOrder ?? ''}`}
                      month={month}
                      row={row}
                      kind="min"
                    />
                  ) : row.minOrder === null ? (
                    <span className="text-xs text-muted-foreground">{t('common.none')}</span>
                  ) : (
                    <span className="font-mono">{formatTugrik(row.minOrder)}</span>
                  )}
                </TableCell>
                <Figures row={row} />
              </TableRow>
            ))}
          </TableBody>
          {data && data.rows.length > 0 ? (
            <TableFooter>
              <TableRow className="font-medium">
                <TableCell>{t('procurement.plan.total')}</TableCell>
                <TableCell className="text-right font-mono">
                  {data.totals.plan === null ? t('common.none') : formatTugrik(data.totals.plan)}
                </TableCell>
                <TableCell />
                <Figures row={data.totals} />
              </TableRow>
            </TableFooter>
          ) : null}
        </ListTable>
        {!plan.isPending && !plan.error && rows.length === 0 ? (
          <EmptyState icon={Target} title={t('procurement.plan.empty')} />
        ) : null}
      </ListCard>
      <p className="mt-3 flex gap-2 rounded-xl bg-info-soft/60 px-4 py-3 text-[0.8125rem] text-muted-foreground ring-1 ring-primary/10">
        <Info aria-hidden className="mt-0.5 size-4 shrink-0 text-primary" />
        <span>
          {t('procurement.plan.receivedHint')} {t('procurement.plan.orderedHint')}
        </span>
      </p>
      <ConfirmDialog
        open={copying}
        onClose={() => setCopying(false)}
        problem={copy.problem}
        title={t('procurement.plan.copyTitle')}
        description={t('procurement.plan.copyHint', { from, month })}
        confirmLabel={t('procurement.plan.copy')}
        pending={mutations.copyPrevious.isPending}
        onConfirm={() =>
          void copy.run(async () => {
            const result = await mutations.copyPrevious.mutateAsync({
              month,
              key: randomUuid(),
            });
            toast.success(
              result.copied > 0
                ? t('procurement.plan.copied', { count: result.copied })
                : t('procurement.plan.copiedNone'),
            );
            setCopying(false);
          })
        }
      />
    </div>
  );
}

/** The bar's width for a percent: within 0–100, one decimal. */
function barWidth(pct: string | null): string {
  return pct === null ? '0' : Decimal.min(Decimal.max(new Decimal(pct), 0), 100).toFixed(1);
}

/** The month's totals as four figures above the table: plan, received, ordered, fulfilment. */
function PlanSummary({ totals, rows }: { totals: PlanFigures; rows: readonly PlanRow[] }) {
  const { t } = useTranslation();
  const planned = rows.filter((row) => row.plan !== null).length;
  return (
    <StatGrid>
      <StatCard
        icon={Target}
        label={t('procurement.plan.columns.plan')}
        value={totals.plan === null ? t('common.none') : formatTugrik(totals.plan)}
        hint={t('procurement.plan.plannedSuppliers', { count: planned })}
      />
      <StatCard
        icon={PackageCheck}
        tone="success"
        label={t('procurement.plan.columns.received')}
        value={formatTugrik(totals.received)}
        hint={
          totals.receivedPct === null
            ? undefined
            : t('procurement.plan.receivedPct', { pct: totals.receivedPct })
        }
      />
      <StatCard
        icon={ClipboardList}
        tone="warning"
        label={t('procurement.plan.columns.ordered')}
        value={formatTugrik(totals.ordered)}
        hint={`${t('procurement.plan.columns.total')}: ${formatTugrik(totals.total)}`}
      />
      <StatCard
        icon={TrendingUp}
        label={t('procurement.plan.columns.fulfilment')}
        value={totals.receivedPct === null ? t('common.none') : `${totals.receivedPct}%`}
        progress={totals.receivedPct === null ? null : barWidth(totals.receivedPct)}
        progressSoft={totals.totalPct === null ? null : barWidth(totals.totalPct)}
        hint={
          totals.totalPct === null
            ? undefined
            : t('procurement.plan.totalPct', { pct: totals.totalPct })
        }
      />
    </StatGrid>
  );
}

/** Received, ordered, their sum and the fulfilment bar of a row or the total. */
function Figures({ row }: { row: PlanFigures }) {
  const { t } = useTranslation();
  return (
    <>
      <TableCell className="text-right font-mono">{formatTugrik(row.received)}</TableCell>
      <TableCell className="text-right font-mono">{formatTugrik(row.ordered)}</TableCell>
      <TableCell className="text-right font-mono font-medium">{formatTugrik(row.total)}</TableCell>
      <TableCell>
        {row.receivedPct === null || row.totalPct === null ? (
          <span className="text-xs text-muted-foreground">{t('common.none')}</span>
        ) : (
          <span className="flex min-w-0 items-center gap-2">
            <span
              className="relative h-2 min-w-12 flex-1 overflow-hidden rounded-full bg-fill"
              aria-hidden
            >
              <span
                className="absolute inset-y-0 left-0 bg-primary/30"
                style={{ width: `${barWidth(row.totalPct)}%` }}
              />
              <span
                className="absolute inset-y-0 left-0 bg-primary"
                style={{ width: `${barWidth(row.receivedPct)}%` }}
              />
            </span>
            <span className="shrink-0 font-mono text-xs">
              <span title={t('procurement.plan.receivedPct', { pct: row.receivedPct })}>
                {row.receivedPct}%
              </span>
              <span className="text-muted-foreground">
                {' · '}
                <span title={t('procurement.plan.totalPct', { pct: row.totalPct })}>
                  {row.totalPct}%
                </span>
              </span>
            </span>
          </span>
        )}
      </TableCell>
    </>
  );
}

/**
 * The plan (or, `kind="min"`, the supplier's smallest order, ADR-0266) typed in place by a
 * manager: saved when the box is left or Enter is pressed.
 */
function PlanCell({
  month,
  row,
  kind = 'plan',
}: {
  month: string;
  row: PlanRow;
  kind?: 'plan' | 'min';
}) {
  const { t } = useTranslation();
  const mutations = usePurchasePlanMutations();
  const action = useAction();
  const current = kind === 'min' ? row.minOrder : row.plan;
  const initial = current === null ? '' : new Decimal(current).toFixed();
  const [text, setText] = useState(initial);
  const value = text.trim().replace(/[\s,]/g, '');
  const invalid = value !== '' && !AMOUNT.test(value);
  const save = () => {
    if (invalid || value === initial) return;
    void action.run(async () => {
      if (kind === 'min') {
        await mutations.setMinOrder.mutateAsync({
          supplierId: row.supplierId,
          amount: value === '' ? null : value,
        });
        toast.success(
          t(value === '' ? 'procurement.plan.minOrderRemoved' : 'procurement.plan.minOrderSaved'),
        );
        return;
      }
      await mutations.set.mutateAsync({
        month,
        supplierId: row.supplierId,
        amount: value === '' ? null : value,
      });
      toast.success(t(value === '' ? 'procurement.plan.removed' : 'procurement.plan.saved'));
    });
  };
  return (
    <Input
      aria-label={t(
        kind === 'min' ? 'procurement.plan.minOrderLabel' : 'procurement.plan.editLabel',
        {
          name: row.supplierName,
        },
      )}
      aria-invalid={invalid || action.problem !== null}
      title={invalid ? t('procurement.plan.invalid') : undefined}
      inputMode="decimal"
      placeholder={kind === 'min' ? t('common.none') : t('procurement.plan.noPlan')}
      className={cn('h-8 text-right font-mono placeholder:font-sans placeholder:text-xs')}
      value={text}
      disabled={mutations.set.isPending || mutations.setMinOrder.isPending}
      onChange={(event) => setText(event.target.value)}
      onBlur={save}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          save();
        }
      }}
    />
  );
}
