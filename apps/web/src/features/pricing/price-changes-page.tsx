import { useQuery } from '@tanstack/react-query';
import type { components } from '@tugeel/api-client';
import { addDays } from '@tugeel/shared/time';
import { CircleCheck, Printer, Tags, TriangleAlert } from 'lucide-react';
import { type ReactNode, useDeferredValue, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import { useApiClient } from '@/app/api-client-context';
import {
  DateFilter,
  EmptyState,
  FilterBar,
  ListCard,
  ListTable,
  SearchField,
  SegmentedControl,
  SkeletonRows,
  SpacerCell,
  SpacerHead,
  TruncateCell,
} from '@/components/list';
import { PageHeader } from '@/components/page-header';
import { ProblemAlert } from '@/components/problem-alert';
import { StatCard, StatGrid } from '@/components/stat-card';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import type { ColumnSpec } from '@/lib/column-layout';
import { formatUbMinute, ubTodayDate } from '@/lib/dayjs';
import { formatCount, formatMnt } from '@/lib/money';
import { problemFromError, unwrap } from '@/lib/problem';
import { useSetParam } from '@/lib/search-params';

type Change = components['schemas']['PriceLabelChange'];
type Status = Change['status'];

const VIEWS = ['all', 'pending', 'printed', 'not_sold'] as const;
type View = (typeof VIEWS)[number];
const isView = (value: string | null): value is View =>
  value !== null && (VIEWS as readonly string[]).includes(value);
const isDay = (value: string | null): value is string =>
  value !== null && /^\d{4}-\d{2}-\d{2}$/.test(value);

const BADGE: Record<Status, 'success' | 'warning' | 'secondary'> = {
  printed: 'success',
  pending: 'warning',
  not_sold: 'secondary',
};

/**
 * 60.5rem in all; a tablet upright (41.2) lets the cause, who printed and the code go, and keeps
 * the product, both prices, when it changed and the label's state.
 */
const COLUMNS: readonly ColumnSpec[] = [
  { key: 'code', kind: 'code', drop: 2 },
  { key: 'name', kind: 'text', weight: 3, min: 11 },
  { key: 'oldPrice', kind: 'money', width: 6.5 },
  { key: 'newPrice', kind: 'money', width: 6.5 },
  { key: 'changedAt', kind: 'date', width: 9 },
  { key: 'cause', kind: 'text', weight: 1, min: 8, drop: 1 },
  { key: 'label', kind: 'text', weight: 1, min: 8.5 },
  { key: 'printed', kind: 'text', weight: 2, min: 10, drop: 1 },
  { key: 'spacer', kind: 'spacer' },
];

function usePriceChanges(dateFrom: string, dateTo: string) {
  const api = useApiClient();
  return useQuery({
    queryKey: ['pricing', 'label-changes', dateFrom, dateTo],
    enabled: dateFrom <= dateTo,
    queryFn: async () =>
      unwrap(
        await api.GET('/api/v1/price-labels/changes', {
          params: { query: { dateFrom, dateTo } },
        }),
      ),
  });
}

/**
 * «Үнийн өөрчлөлт» (ADR-0288): the products whose price changed in the chosen days, each with its
 * old and new price, why it changed, and whether a seller printed its label since. The figures
 * above filter the list; `?from`, `?to` and `?view` keep the choice in the address, so the
 * morning notice opens yesterday's unprinted ones.
 */
export function PriceChangesPage() {
  const { t } = useTranslation();
  const [params] = useSearchParams();
  const setParam = useSetParam();
  const today = ubTodayDate();
  const fromParam = params.get('from');
  const toParam = params.get('to');
  const viewParam = params.get('view');
  const dateFrom = isDay(fromParam) ? fromParam : today;
  const dateTo = isDay(toParam) ? toParam : dateFrom > today ? dateFrom : today;
  const view: View = isView(viewParam) ? viewParam : 'all';
  const [search, setSearch] = useState('');
  const q = useDeferredValue(search.trim().toLowerCase());
  const changes = usePriceChanges(dateFrom, dateTo);
  const counts = changes.data?.counts;

  const rows = useMemo(() => {
    const all = changes.data?.rows ?? [];
    return all.filter(
      (row) =>
        (view === 'all' || row.status === view) &&
        (q === '' || row.name.toLowerCase().includes(q) || row.code.toLowerCase().includes(q)),
    );
  }, [changes.data, view, q]);

  const setDay = (key: 'from' | 'to', value: string | undefined) => setParam(key, value ?? null);
  const quick = (from: string, to: string) => {
    setParam('from', from);
    setParam('to', to);
  };
  const viewLabel = (value: View) => {
    const count =
      value === 'all'
        ? counts?.changed
        : value === 'pending'
          ? counts?.pending
          : value === 'printed'
            ? counts?.printed
            : counts?.notSold;
    return count === undefined
      ? t(`pricing.changes.views.${value}`)
      : t('pricing.changes.viewCount', {
          view: t(`pricing.changes.views.${value}`),
          count: formatCount(count),
        });
  };

  return (
    <div>
      <PageHeader
        title={t('pricing.changes.title')}
        description={t('pricing.changes.description')}
      />
      <StatGrid>
        <StatButton onClick={() => setParam('view', null)} active={view === 'all'}>
          <StatCard
            icon={Tags}
            label={t('pricing.changes.stats.changed')}
            value={counts ? formatCount(counts.changed) : t('common.none')}
          />
        </StatButton>
        <StatButton onClick={() => setParam('view', 'pending')} active={view === 'pending'}>
          <StatCard
            icon={TriangleAlert}
            tone="warning"
            label={t('pricing.changes.stats.pending')}
            value={counts ? formatCount(counts.pending) : t('common.none')}
          />
        </StatButton>
        <StatButton onClick={() => setParam('view', 'printed')} active={view === 'printed'}>
          <StatCard
            icon={Printer}
            tone="success"
            label={t('pricing.changes.stats.printed')}
            value={counts ? formatCount(counts.printed) : t('common.none')}
          />
        </StatButton>
        <StatButton onClick={() => setParam('view', 'not_sold')} active={view === 'not_sold'}>
          <StatCard
            icon={CircleCheck}
            tone="neutral"
            label={t('pricing.changes.stats.notSold')}
            value={counts ? formatCount(counts.notSold) : t('common.none')}
          />
        </StatButton>
      </StatGrid>
      <FilterBar>
        <SegmentedControl
          name={t('pricing.changes.period')}
          options={['today', 'yesterday', 'week'] as const}
          value={
            dateTo === today && dateFrom === today
              ? 'today'
              : dateFrom === addDays(today, -1) && dateTo === dateFrom
                ? 'yesterday'
                : dateFrom === addDays(today, -6) && dateTo === today
                  ? 'week'
                  : ('' as 'today')
          }
          label={(value) => t(`pricing.changes.periods.${value}`)}
          onChange={(value) =>
            value === 'today'
              ? quick(today, today)
              : value === 'yesterday'
                ? quick(addDays(today, -1), addDays(today, -1))
                : quick(addDays(today, -6), today)
          }
        />
        <DateFilter
          label={t('pricing.changes.from')}
          value={dateFrom}
          onChange={(value) => setDay('from', value)}
        />
        <DateFilter
          label={t('pricing.changes.to')}
          value={dateTo}
          onChange={(value) => setDay('to', value)}
        />
        <SegmentedControl
          name={t('pricing.changes.columns.label')}
          options={VIEWS}
          value={view}
          label={viewLabel}
          onChange={(value) => setParam('view', value === 'all' ? null : value)}
        />
        <SearchField
          className="sm:w-56"
          aria-label={t('common.search')}
          placeholder={t('catalog.products.searchPlaceholder')}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
      </FilterBar>
      <ProblemAlert problem={problemFromError(changes.error)} />
      {dateFrom > dateTo ? (
        <Alert variant="destructive" className="mb-3">
          <AlertDescription>{t('pricing.changes.badRange')}</AlertDescription>
        </Alert>
      ) : null}
      {changes.data?.truncated ? (
        <Alert className="mb-3">
          <AlertDescription>{t('pricing.changes.truncated')}</AlertDescription>
        </Alert>
      ) : null}
      <ListCard scroll>
        <ListTable columns={COLUMNS}>
          <TableHeader>
            <TableRow>
              <TableHead>{t('catalog.products.columns.sku')}</TableHead>
              <TableHead>{t('catalog.products.columns.name')}</TableHead>
              <TableHead className="text-right">{t('pricing.changes.columns.oldPrice')}</TableHead>
              <TableHead className="text-right">{t('pricing.changes.columns.newPrice')}</TableHead>
              <TableHead>{t('pricing.changes.columns.changedAt')}</TableHead>
              <TableHead>{t('pricing.changes.columns.cause')}</TableHead>
              <TableHead>{t('pricing.changes.columns.label')}</TableHead>
              <TableHead>{t('pricing.changes.columns.printed')}</TableHead>
              <SpacerHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {changes.isPending && dateFrom <= dateTo ? <SkeletonRows columns={9} /> : null}
            {rows.map((row) => {
              // A receipt at a dearer price raised it by the supplier's rule (owner 2026-12-13).
              const raised =
                row.cause === 'receipt' &&
                row.oldPrice !== null &&
                Number(row.newPrice) > Number(row.oldPrice);
              const cause = raised
                ? row.receiptNumber
                  ? t('pricing.changes.causeReceiptUp', { number: row.receiptNumber })
                  : t('pricing.changes.causeUp')
                : row.cause === 'receipt' && row.receiptNumber
                  ? t('pricing.changes.causeReceipt', { number: row.receiptNumber })
                  : t(`pricing.changes.causes.${row.cause}`);
              const printed =
                row.printedAt === null
                  ? ''
                  : t('pricing.changes.printedBy', {
                      at: formatUbMinute(row.printedAt),
                      name: row.printedByName ?? '',
                      till: row.tillCode ?? '',
                    });
              const up = row.oldPrice !== null && Number(row.newPrice) > Number(row.oldPrice);
              return (
                <TableRow key={row.productId}>
                  <TableCell className="font-mono">{row.code}</TableCell>
                  <TruncateCell text={row.name}>
                    <Link
                      to={`/catalog/products/${row.productId}`}
                      className="font-medium underline-offset-4 hover:underline"
                    >
                      {row.name}
                    </Link>
                    {row.changes > 1 ? (
                      <span className="ml-1.5 text-xs text-muted-foreground">
                        {t('pricing.changes.times', { count: row.changes })}
                      </span>
                    ) : null}
                  </TruncateCell>
                  <TableCell className="text-right font-mono text-muted-foreground">
                    {row.oldPrice === null
                      ? t('pricing.changes.firstPrice')
                      : t('pricing.money', { amount: formatMnt(row.oldPrice) })}
                  </TableCell>
                  <TableCell
                    className={
                      row.oldPrice === null
                        ? 'text-right font-mono font-medium'
                        : up
                          ? 'text-right font-mono font-medium text-destructive'
                          : 'text-right font-mono font-medium text-success'
                    }
                  >
                    {t('pricing.money', { amount: formatMnt(row.newPrice) })}
                  </TableCell>
                  <TableCell className="font-mono text-muted-foreground">
                    {formatUbMinute(row.changedAt)}
                  </TableCell>
                  <TruncateCell text={cause} className="text-muted-foreground">
                    {cause}
                  </TruncateCell>
                  <TableCell>
                    <Badge variant={BADGE[row.status]}>
                      {t(`pricing.changes.status.${row.status}`)}
                    </Badge>
                  </TableCell>
                  <TruncateCell text={printed} className="text-muted-foreground">
                    {printed}
                  </TruncateCell>
                  <SpacerCell />
                </TableRow>
              );
            })}
          </TableBody>
        </ListTable>
        {!changes.isPending && rows.length === 0 ? (
          <EmptyState
            icon={Tags}
            title={
              (changes.data?.rows.length ?? 0) === 0
                ? t('pricing.changes.empty')
                : t('pricing.changes.emptyFiltered')
            }
          />
        ) : null}
      </ListCard>
    </div>
  );
}

/** A figure that filters the list: the whole card is the button, ringed while it is the view. */
function StatButton(props: { children: ReactNode; active: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-pressed={props.active}
      onClick={props.onClick}
      className={
        props.active
          ? 'rounded-xl text-left ring-2 ring-primary outline-none focus-visible:ring-ring'
          : 'rounded-xl text-left outline-none focus-visible:ring-2 focus-visible:ring-ring'
      }
    >
      {props.children}
    </button>
  );
}
