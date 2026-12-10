import { keepPreviousData, useInfiniteQuery } from '@tanstack/react-query';
import type { paths } from '@tugeel/api-client';
import { PackageX } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import { useApiClient } from '@/app/api-client-context';
import {
  EmptyState,
  FilterBar,
  ListCard,
  ListTable,
  LoadMore,
  SearchField,
  SegmentedControl,
  SkeletonRows,
  TruncateCell,
} from '@/components/list';
import { NativeSelect } from '@/components/native-select';
import { PageHeader } from '@/components/page-header';
import { ProblemAlert } from '@/components/problem-alert';
import { Badge } from '@/components/ui/badge';
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import type { ColumnSpec } from '@/lib/column-layout';
import { formatUbMinute } from '@/lib/dayjs';
import { formatQty } from '@/lib/money';
import { problemFromError, unwrap } from '@/lib/problem';
import { useSetParam } from '@/lib/search-params';
import { useDebounced } from '@/lib/use-debounced';
import type { StockMovement } from './api';

type Report =
  paths['/api/v1/reports/stock-outs']['get']['responses'][200]['content']['application/json'];
type Row = Report['rows'][number];
type Query = NonNullable<paths['/api/v1/reports/stock-outs']['get']['parameters']['query']>;

const VIEWS = ['current', 'history'] as const;
type View = (typeof VIEWS)[number];
const DAYS = ['7', '30', '90'] as const;
const DAY_NUMBERS = { '7': 7, '30': 30, '90': 90 } as const;
const ALL = 'all';

function useStockOuts(query: Query) {
  const api = useApiClient();
  return useInfiniteQuery({
    queryKey: ['reports', 'stock-outs', query],
    initialPageParam: 0,
    queryFn: async ({ pageParam, signal }) =>
      unwrap(
        await api.GET('/api/v1/reports/stock-outs', {
          params: { query: { ...query, offset: pageParam, limit: 200 } },
          signal,
        }),
      ),
    getNextPageParam: (page) => page.nextOffset ?? undefined,
    placeholderData: keepPreviousData,
    // The hours run on: read again every few minutes while the page is open.
    refetchInterval: 5 * 60_000,
  });
}

/**
 * «Агуулах → Тасарсан бараа» (ADR-0334): what ran out at a product's home warehouse or a hall,
 * since when and for how long; a product that never had stock there never shows. «Түүх» lists the
 * outages of the last days and when the goods came back.
 */
export function StockOutsPage() {
  const { t } = useTranslation();
  const [params] = useSearchParams();
  const setParam = useSetParam();
  const view: View = params.get('view') === 'history' ? 'history' : 'current';
  const rawDays = params.get('days');
  const days = rawDays === '7' || rawDays === '90' ? rawDays : '30';
  const location = params.get('location') ?? ALL;
  const [q, setQ] = useState(params.get('q') ?? '');
  const debounced = useDebounced(q.trim(), 300);
  const warehouseId = location === ALL ? undefined : Number.parseInt(location, 10);
  const report = useStockOuts({
    view,
    ...(view === 'history' ? { days: DAY_NUMBERS[days] } : {}),
    ...(warehouseId !== undefined && Number.isSafeInteger(warehouseId) ? { warehouseId } : {}),
    ...(debounced ? { q: debounced } : {}),
  });
  const first = report.data?.pages[0];
  const rows = report.data?.pages.flatMap((page) => page.rows) ?? [];
  const locations = first?.locations ?? [];
  const total = locations.reduce((sum, place) => sum + place.count, 0);
  const locationOptions = [ALL, ...locations.map((place) => String(place.warehouseId))];
  const locationLabel = (value: string) => {
    if (value === ALL) return t('inventory.stockOuts.allLocations', { count: total });
    const place = locations.find((item) => String(item.warehouseId) === value);
    return place
      ? t('inventory.stockOuts.location', {
          name: place.warehouseName,
          count: place.count,
        })
      : value;
  };
  const allPlaces = location === ALL;
  const history = view === 'history';

  const columnSpec: ColumnSpec[] = [
    ...(allPlaces ? [{ key: 'location', kind: 'text', weight: 1, min: 8 } as const] : []),
    { key: 'product', kind: 'text', weight: 3, min: 12 },
    { key: 'outAt', kind: 'datetime', width: 10 },
    ...(history ? [{ key: 'backAt', kind: 'datetime', width: 10 } as const] : []),
    { key: 'duration', kind: 'status', width: 9 },
    { key: 'how', kind: 'status', drop: 2 },
    { key: 'min', kind: 'qty', width: 5, drop: 1 },
    { key: 'ordered', kind: 'qty', width: 7 },
    { key: 'home', kind: 'qty', width: 7, drop: 1 },
  ];

  return (
    <div>
      <PageHeader
        title={t('inventory.stockOuts.title')}
        description={t('inventory.stockOuts.intro')}
      />
      <FilterBar>
        <SegmentedControl
          name={t('inventory.stockOuts.viewLabel')}
          options={VIEWS}
          value={view}
          label={(value) => t(`inventory.stockOuts.views.${value}`)}
          onChange={(value) => setParam('view', value === 'current' ? null : value)}
        />
        {history ? (
          <NativeSelect
            variant="filter"
            aria-label={t('inventory.stockOuts.daysLabel')}
            active={days !== '30'}
            value={days}
            onChange={(event) =>
              setParam('days', event.target.value === '30' ? null : event.target.value)
            }
          >
            {DAYS.map((value) => (
              <option key={value} value={value}>
                {t('inventory.stockOuts.days', { count: DAY_NUMBERS[value] })}
              </option>
            ))}
          </NativeSelect>
        ) : null}
        <SearchField
          aria-label={t('inventory.stockOuts.search')}
          placeholder={t('inventory.stockOuts.search')}
          value={q}
          onChange={(event) => {
            setQ(event.target.value);
            setParam('q', event.target.value.trim() || null);
          }}
        />
      </FilterBar>
      {locations.length > 0 ? (
        <div className="mb-3">
          <SegmentedControl
            name={t('inventory.stockOuts.locationLabel')}
            options={locationOptions}
            value={locationOptions.includes(location) ? location : ALL}
            label={locationLabel}
            onChange={(value) => setParam('location', value === ALL ? null : value)}
          />
        </div>
      ) : null}
      <ProblemAlert problem={problemFromError(report.error)} onRetry={report.refetch} />
      <ListCard scroll>
        <ListTable columns={columnSpec}>
          <TableHeader>
            <TableRow>
              {allPlaces ? (
                <TableHead>{t('inventory.stockOuts.columns.location')}</TableHead>
              ) : null}
              <TableHead>{t('inventory.stockOuts.columns.product')}</TableHead>
              <TableHead>{t('inventory.stockOuts.columns.outAt')}</TableHead>
              {history ? <TableHead>{t('inventory.stockOuts.columns.backAt')}</TableHead> : null}
              <TableHead>{t('inventory.stockOuts.columns.duration')}</TableHead>
              <TableHead>{t('inventory.stockOuts.columns.how')}</TableHead>
              <TableHead className="text-right">{t('inventory.stockOuts.columns.min')}</TableHead>
              <TableHead className="text-right">
                {t('inventory.stockOuts.columns.ordered')}
              </TableHead>
              <TableHead className="text-right">{t('inventory.stockOuts.columns.home')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {report.isPending ? <SkeletonRows columns={columnSpec.length} /> : null}
            {rows.map((row) => (
              <StockOutRow
                key={`${row.warehouseId}:${row.productId}:${row.outAt}`}
                row={row}
                allPlaces={allPlaces}
                history={history}
              />
            ))}
          </TableBody>
        </ListTable>
        {!report.isPending && !report.error && rows.length === 0 ? (
          <EmptyState
            icon={PackageX}
            title={t(history ? 'inventory.stockOuts.emptyHistory' : 'inventory.stockOuts.empty')}
          />
        ) : null}
        <LoadMore query={report} />
      </ListCard>
    </div>
  );
}

function StockOutRow(props: { row: Row; allPlaces: boolean; history: boolean }) {
  const { t } = useTranslation();
  const { row } = props;
  const qty = (value: string) =>
    t('inventory.qtyWithUnit', { qty: formatQty(value), unit: row.unit ?? '' });
  const daysOut = Math.floor(row.hoursOut / 24);
  const hours = row.hoursOut % 24;
  const duration =
    row.hoursOut < 1
      ? t('inventory.stockOuts.lessThanHour')
      : daysOut === 0
        ? t('inventory.stockOuts.hours', { hours })
        : t('inventory.stockOuts.daysHours', { days: daysOut, hours });
  const stillOut = row.backAt === null;
  return (
    <TableRow>
      {props.allPlaces ? <TableCell>{row.warehouseName}</TableCell> : null}
      <TruncateCell text={`${row.sku} ${row.name}`}>
        <Link
          to={`/inventory/stock/${row.productId}`}
          className="text-link underline-offset-4 hover:underline"
        >
          <span className="font-mono text-muted-foreground">{row.sku}</span> {row.name}
        </Link>
      </TruncateCell>
      <TableCell className="font-mono">{formatUbMinute(row.outAt)}</TableCell>
      {props.history ? (
        <TableCell className="font-mono">
          {row.backAt === null ? t('inventory.stockOuts.stillOut') : formatUbMinute(row.backAt)}
        </TableCell>
      ) : null}
      <TableCell>
        <Badge variant={stillOut ? (row.hoursOut >= 72 ? 'destructive' : 'warning') : 'secondary'}>
          {duration}
        </Badge>
      </TableCell>
      <TableCell>
        {t(`inventory.movements.docTypes.${row.outDocType as StockMovement['docType']}`)}
      </TableCell>
      <TableCell className="text-right font-mono">
        {row.minQty === null ? t('common.none') : formatQty(row.minQty)}
      </TableCell>
      <TableCell className="text-right font-mono">
        {row.orderedQty === null ? t('common.none') : qty(row.orderedQty)}
      </TableCell>
      <TableCell className="text-right font-mono">
        {row.homeOnHand === null ? t('common.none') : qty(row.homeOnHand)}
      </TableCell>
    </TableRow>
  );
}
