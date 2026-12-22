import { keepPreviousData, useInfiniteQuery } from '@tanstack/react-query';
import type { paths } from '@tugeel/api-client';
import { PackageX, Settings2, ShoppingCart, UserX, X } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import { useApiClient } from '@/app/api-client-context';
import { useHasPermission } from '@/app/auth-context';
import {
  EmptyState,
  FilterBar,
  FilterToggle,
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
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog } from '@/components/ui/dialog';
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import type { ColumnSpec } from '@/lib/column-layout';
import { formatUbMinute } from '@/lib/dayjs';
import { formatQty } from '@/lib/money';
import { problemFromError, unwrap } from '@/lib/problem';
import { useSetParam } from '@/lib/search-params';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import { useDebounced } from '@/lib/use-debounced';
import type { StockMovement } from './api';
import { randomUuid } from '@/lib/uuid';
import { useStockOutCharges, useStockOutMutations } from './stock-outs-api';
import { HallUnsentList } from './hall-unsent-list';
import { StockOutChargeDialog, StockOutRulesDialog } from './stock-outs-dialogs';

type Report =
  paths['/api/v1/reports/stock-outs']['get']['responses'][200]['content']['application/json'];
type Row = Report['rows'][number];
type Query = NonNullable<paths['/api/v1/reports/stock-outs']['get']['parameters']['query']>;

const VIEWS = ['current', 'unsent', 'history', 'charges'] as const;
const TIMES = ['all', 'peak', 'normal'] as const;
type Time = (typeof TIMES)[number];
type View = (typeof VIEWS)[number];
const DAYS = ['7', '30', '90'] as const;
const DAY_NUMBERS = { '7': 7, '30': 30, '90': 90 } as const;
const ALL = 'all';

function useStockOuts(query: Query, enabled: boolean) {
  const api = useApiClient();
  return useInfiniteQuery({
    queryKey: ['reports', 'stock-outs', query],
    enabled,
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
  const rawView = params.get('view');
  const view: View = VIEWS.find((value) => value === rawView) ?? 'current';
  const rawTime = params.get('time');
  const time: Time = rawTime === 'peak' || rawTime === 'normal' ? rawTime : 'all';
  const liable = params.get('liable') === '1';
  const canCharge = useHasPermission('pos.stockouts.charge');
  const canSetRules = useHasPermission('pos.manage');
  const [rulesOpen, setRulesOpen] = useState(false);
  const [charging, setCharging] = useState<Row | null>(null);
  const canOrder = useHasPermission('pos.stockouts.order');
  const [ticked, setTicked] = useState<ReadonlyMap<string, Row>>(new Map());
  const mutations = useStockOutMutations();
  const ordering = useAction();
  const rawDays = params.get('days');
  const days = rawDays === '7' || rawDays === '90' ? rawDays : '30';
  const location = params.get('location') ?? ALL;
  const [q, setQ] = useState(params.get('q') ?? '');
  const debounced = useDebounced(q.trim(), 300);
  const warehouseId = location === ALL ? undefined : Number.parseInt(location, 10);
  const charges = view === 'charges';
  // «Заалд гараагүй» (ADR-0390) reads its own report and draws its own list.
  const unsent = view === 'unsent';
  const report = useStockOuts(
    {
      view: view === 'history' ? 'history' : 'current',
      ...(time === 'all' ? {} : { time }),
      ...(liable ? { liable: true } : {}),
      ...(view === 'history' ? { days: DAY_NUMBERS[days] } : {}),
      ...(warehouseId !== undefined && Number.isSafeInteger(warehouseId) ? { warehouseId } : {}),
      ...(debounced ? { q: debounced } : {}),
    },
    !unsent,
  );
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
  // Owner 2026-12-11: a hall's outage nobody has ordered is ticked and ordered from here.
  const selectable = !history && canOrder;
  const orderable = rows.filter(canOrderRow);
  const tickedRows = [...ticked.values()];
  const toggle = (row: Row, on: boolean) =>
    setTicked((current) => {
      const next = new Map(current);
      if (on) next.set(rowKey(row), row);
      else next.delete(rowKey(row));
      return next;
    });
  const placeOrders = () =>
    void ordering.run(async () => {
      const byHall = new Map<number, Row[]>();
      for (const row of tickedRows) {
        byHall.set(row.warehouseId, [...(byHall.get(row.warehouseId) ?? []), row]);
      }
      const numbers: string[] = [];
      let skipped = 0;
      for (const [warehouseId, hallRows] of byHall) {
        const done = await mutations.order.mutateAsync({
          key: randomUuid(),
          body: {
            warehouseId,
            lines: hallRows.map((row) => ({
              productId: row.productId,
              qty: row.suggestQty ?? '1',
            })),
          },
        });
        numbers.push(...done.orders.map((order) => order.number ?? String(order.id)));
        skipped += done.alreadyOrdered + done.nothingFree + done.notSellable;
      }
      setTicked(new Map());
      toast.success(
        numbers.length > 0
          ? t('inventory.stockOuts.order.done', { numbers: numbers.join(', ') })
          : t('inventory.stockOuts.order.none'),
      );
      if (skipped > 0) toast.info(t('inventory.stockOuts.order.skipped', { count: skipped }));
    });

  const columnSpec: ColumnSpec[] = [
    ...(selectable ? [{ key: 'check', kind: 'check' } as const] : []),
    ...(allPlaces ? [{ key: 'location', kind: 'text', weight: 1, min: 8 } as const] : []),
    { key: 'product', kind: 'text', weight: 3, min: 12 },
    { key: 'outAt', kind: 'datetime', width: 10 },
    ...(history ? [{ key: 'backAt', kind: 'datetime', width: 10 } as const] : []),
    { key: 'duration', kind: 'status', width: 9 },
    { key: 'how', kind: 'status', drop: 2 },
    { key: 'min', kind: 'qty', width: 5, drop: 1 },
    { key: 'ordered', kind: 'qty', width: 7 },
    { key: 'home', kind: 'qty', width: 7, drop: 1 },
    { key: 'liability', kind: 'text', weight: 2, min: 10 },
  ];

  return (
    <div>
      <PageHeader
        title={t('inventory.stockOuts.title')}
        description={t(unsent ? 'inventory.stockOuts.unsent.intro' : 'inventory.stockOuts.intro')}
        actions={
          canSetRules ? (
            <Button variant="outline" onClick={() => setRulesOpen(true)}>
              <Settings2 />
              {t('inventory.stockOuts.rules.open')}
            </Button>
          ) : null
        }
      />
      <Dialog open={rulesOpen} onOpenChange={setRulesOpen}>
        {rulesOpen ? <StockOutRulesDialog onClose={() => setRulesOpen(false)} /> : null}
      </Dialog>
      <Dialog open={charging !== null} onOpenChange={(open) => (open ? null : setCharging(null))}>
        {charging ? (
          <StockOutChargeDialog
            warehouseId={charging.warehouseId}
            warehouseName={charging.warehouseName}
            productId={charging.productId}
            productName={charging.name}
            outAt={charging.outAt}
            onClose={() => setCharging(null)}
          />
        ) : null}
      </Dialog>
      <FilterBar>
        <SegmentedControl
          name={t('inventory.stockOuts.viewLabel')}
          options={VIEWS}
          value={view}
          label={(value) => t(`inventory.stockOuts.views.${value}`)}
          onChange={(value) => {
            // The two sides name different places: the chosen one does not carry over.
            if (value === 'unsent' || unsent) setParam('location', null);
            setParam('view', value === 'current' ? null : value);
          }}
        />
        {history || charges ? (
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
        {charges || unsent ? null : (
          <>
            <SegmentedControl
              name={t('inventory.stockOuts.timeLabel')}
              options={TIMES}
              value={time}
              label={(value) => t(`inventory.stockOuts.times.${value}`)}
              onChange={(value) => setParam('time', value === 'all' ? null : value)}
            />
            <FilterToggle
              label={t('inventory.stockOuts.liableOnly')}
              checked={liable}
              onCheckedChange={(on) => setParam('liable', on ? '1' : null)}
            />
          </>
        )}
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
      {!unsent && locations.length > 0 ? (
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
      {!charges && !history && !unsent && (first?.unsetHalls.length ?? 0) > 0 ? (
        <Alert className="mb-3">
          <AlertDescription className="flex flex-wrap items-center gap-x-3 gap-y-1">
            {t('inventory.stockOuts.unset.text', {
              halls: first?.unsetHalls.map((hall) => hall.warehouseName).join(', '),
            })}
            {canSetRules ? (
              <Button variant="outline" size="sm" onClick={() => setRulesOpen(true)}>
                <Settings2 />
                {t('inventory.stockOuts.unset.set')}
              </Button>
            ) : (
              <span className="text-muted-foreground">{t('inventory.stockOuts.unset.ask')}</span>
            )}
          </AlertDescription>
        </Alert>
      ) : null}
      {selectable && !charges && !unsent && tickedRows.length > 0 ? (
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <Button onClick={placeOrders} disabled={mutations.order.isPending}>
            <ShoppingCart />
            {t('inventory.stockOuts.order.submit', { count: tickedRows.length })}
          </Button>
          <Button variant="ghost" onClick={() => setTicked(new Map())}>
            {t('inventory.stockOuts.order.clear')}
          </Button>
        </div>
      ) : null}
      {charges || unsent ? null : <ProblemAlert problem={ordering.problem} />}
      {unsent ? (
        <HallUnsentList q={debounced} />
      ) : charges ? (
        <ChargesList
          days={DAY_NUMBERS[days]}
          warehouseId={
            warehouseId !== undefined && Number.isSafeInteger(warehouseId) ? warehouseId : undefined
          }
          q={debounced}
          canCancel={canCharge}
        />
      ) : (
        <>
          <ProblemAlert problem={problemFromError(report.error)} onRetry={report.refetch} />
          <ListCard scroll>
            <ListTable columns={columnSpec}>
              <TableHeader>
                <TableRow>
                  {selectable ? (
                    <TableHead>
                      <Checkbox
                        aria-label={t('inventory.stockOuts.order.selectAll')}
                        disabled={orderable.length === 0}
                        checked={
                          orderable.length > 0 && orderable.every((row) => ticked.has(rowKey(row)))
                            ? true
                            : tickedRows.length > 0
                              ? 'indeterminate'
                              : false
                        }
                        onCheckedChange={(checked) =>
                          setTicked(
                            checked === true
                              ? new Map(orderable.map((row) => [rowKey(row), row]))
                              : new Map(),
                          )
                        }
                      />
                    </TableHead>
                  ) : null}
                  {allPlaces ? (
                    <TableHead>{t('inventory.stockOuts.columns.location')}</TableHead>
                  ) : null}
                  <TableHead>{t('inventory.stockOuts.columns.product')}</TableHead>
                  <TableHead>{t('inventory.stockOuts.columns.outAt')}</TableHead>
                  {history ? (
                    <TableHead>{t('inventory.stockOuts.columns.backAt')}</TableHead>
                  ) : null}
                  <TableHead>{t('inventory.stockOuts.columns.duration')}</TableHead>
                  <TableHead>{t('inventory.stockOuts.columns.how')}</TableHead>
                  <TableHead className="text-right">
                    {t('inventory.stockOuts.columns.min')}
                  </TableHead>
                  <TableHead className="text-right">
                    {t('inventory.stockOuts.columns.ordered')}
                  </TableHead>
                  <TableHead className="text-right">
                    {t('inventory.stockOuts.columns.home')}
                  </TableHead>
                  <TableHead>{t('inventory.stockOuts.columns.liability')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {report.isPending ? <SkeletonRows columns={columnSpec.length} /> : null}
                {rows.map((row) => (
                  <StockOutRow
                    key={rowKey(row)}
                    row={row}
                    selectable={selectable}
                    ticked={ticked.has(rowKey(row))}
                    onTick={(on) => toggle(row, on)}
                    allPlaces={allPlaces}
                    history={history}
                    canCharge={canCharge}
                    onCharge={() => setCharging(row)}
                  />
                ))}
              </TableBody>
            </ListTable>
            {!report.isPending && !report.error && rows.length === 0 ? (
              <EmptyState
                icon={PackageX}
                title={t(
                  history ? 'inventory.stockOuts.emptyHistory' : 'inventory.stockOuts.empty',
                )}
              />
            ) : null}
            <LoadMore query={report} />
          </ListCard>
        </>
      )}
    </div>
  );
}

function rowKey(row: Row): string {
  return `${row.warehouseId}:${row.productId}:${row.outAt}`;
}

/** A hall's outage still out, not ordered, with something free at home to send. */
function canOrderRow(row: Row): boolean {
  return (
    row.warehouseKind === 'STORE' &&
    row.backAt === null &&
    row.orders.length === 0 &&
    row.suggestQty !== null
  );
}

function StockOutRow(props: {
  row: Row;
  selectable: boolean;
  ticked: boolean;
  onTick: (on: boolean) => void;
  allPlaces: boolean;
  history: boolean;
  canCharge: boolean;
  onCharge: () => void;
}) {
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
      {props.selectable ? (
        <TableCell className="p-0 first:pl-0">
          {canOrderRow(row) ? (
            <label className="flex cursor-pointer items-center py-2.5 pr-3 pl-4">
              <Checkbox
                aria-label={t('inventory.stockOuts.order.selectRow', { name: row.sku })}
                checked={props.ticked}
                onCheckedChange={(checked) => props.onTick(checked === true)}
              />
            </label>
          ) : null}
        </TableCell>
      ) : null}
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
        <Ordered row={row} qty={qty} />
      </TableCell>
      <TableCell className="text-right font-mono">
        {row.homeOnHand === null ? t('common.none') : qty(row.homeOnHand)}
      </TableCell>
      <TableCell>
        <Liability row={row} canCharge={props.canCharge} onCharge={props.onCharge} />
      </TableCell>
    </TableRow>
  );
}

/**
 * «Захиалсан» (owner 2026-12-11): the quantity opens its order; several orders list their numbers.
 * A home warehouse's outage nobody ordered links to «Захиалах барааны хяналт» for the product.
 */
function Ordered(props: { row: Row; qty: (value: string) => string }) {
  const { t } = useTranslation();
  const { row } = props;
  const link = (order: Row['orders'][number]) =>
    order.kind === 'PURCHASE' ? `/procurement/orders/${order.id}` : `/sales/orders/${order.id}`;
  const linkClass = 'text-link underline-offset-4 hover:underline';
  const [first, ...rest] = row.orders;
  if (row.orderedQty === null || first === undefined) {
    if (row.warehouseKind !== 'STORE' && row.backAt === null) {
      return (
        <Link to={`/procurement/reorder?q=${encodeURIComponent(row.sku)}`} className={linkClass}>
          {t('inventory.stockOuts.order.reorder')}
        </Link>
      );
    }
    return row.orderedQty === null ? <>{t('common.none')}</> : <>{props.qty(row.orderedQty)}</>;
  }
  return (
    <div className="flex flex-col items-end">
      <Link to={link(first)} className={linkClass}>
        {props.qty(row.orderedQty)}
      </Link>
      {rest.length > 0 ? (
        <span className="text-xs">
          {row.orders.map((order, index) => (
            <span key={order.id}>
              {index > 0 ? ', ' : null}
              <Link to={link(order)} className={linkClass}>
                {order.number ?? order.id}
              </Link>
            </span>
          ))}
        </span>
      ) : null}
    </div>
  );
}

/**
 * ADR-0337: why a hall's outage may be held against someone (peak hours, past the restock hours),
 * the people it is charged to, and «Тооцох» for the floor organiser.
 */
function Liability(props: { row: Row; canCharge: boolean; onCharge: () => void }) {
  const { t } = useTranslation();
  const { row } = props;
  if (row.peak === null) return <>{t('common.none')}</>;
  const liable = row.peak || row.late;
  return (
    <div className="flex flex-wrap items-center gap-1">
      <Badge variant={row.peak ? 'destructive' : 'secondary'}>
        {t(row.peak ? 'inventory.stockOuts.times.peak' : 'inventory.stockOuts.times.normal')}
      </Badge>
      {row.late ? <Badge variant="warning">{t('inventory.stockOuts.late')}</Badge> : null}
      {row.charges.map((charge) => (
        <Badge key={charge.id} variant="outline">
          {charge.name}
        </Badge>
      ))}
      {liable && props.canCharge ? (
        <Button variant="ghost" size="sm" onClick={props.onCharge}>
          <UserX />
          {t('inventory.stockOuts.charge.open')}
        </Button>
      ) : null}
    </div>
  );
}

/** «Хариуцлага» (ADR-0337): the charges of the last days, by person, each one cancellable. */
function ChargesList(props: {
  days: 7 | 30 | 90;
  warehouseId: number | undefined;
  q: string;
  canCancel: boolean;
}) {
  const { t } = useTranslation();
  const [person, setPerson] = useState<number | undefined>();
  const list = useStockOutCharges(
    {
      days: props.days,
      ...(props.warehouseId === undefined ? {} : { warehouseId: props.warehouseId }),
      ...(person === undefined ? {} : { userId: person }),
      ...(props.q ? { q: props.q } : {}),
    },
    true,
  );
  const mutations = useStockOutMutations();
  const action = useAction();
  const rows = list.data?.rows ?? [];
  const people = list.data?.people ?? [];
  const cancel = (id: number) =>
    void action.run(async () => {
      await mutations.cancel.mutateAsync({ key: randomUuid(), id });
      toast.success(t('inventory.stockOuts.charge.cancelled'));
    });
  const columnSpec: ColumnSpec[] = [
    { key: 'person', kind: 'text', weight: 1, min: 9 },
    { key: 'location', kind: 'text', weight: 1, min: 8 },
    { key: 'product', kind: 'text', weight: 3, min: 12 },
    { key: 'outAt', kind: 'datetime', width: 10 },
    { key: 'why', kind: 'status', width: 10 },
    { key: 'note', kind: 'text', weight: 2, min: 8, drop: 1 },
    { key: 'by', kind: 'text', weight: 1, min: 8, drop: 1 },
    ...(props.canCancel ? [{ key: 'actions', kind: 'actions', actions: 1 } as const] : []),
  ];
  return (
    <>
      {people.length > 0 ? (
        <div className="mb-3">
          <SegmentedControl
            name={t('inventory.stockOuts.chargeList.person')}
            options={['all', ...people.map((item) => String(item.userId))]}
            value={person === undefined ? 'all' : String(person)}
            label={(value) => {
              if (value === 'all') {
                return t('inventory.stockOuts.chargeList.everyone', {
                  count: people.reduce((sum, item) => sum + item.count, 0),
                });
              }
              const item = people.find((one) => String(one.userId) === value);
              return item
                ? t('inventory.stockOuts.location', { name: item.userName, count: item.count })
                : value;
            }}
            onChange={(value) =>
              setPerson(value === 'all' ? undefined : Number.parseInt(value, 10))
            }
          />
        </div>
      ) : null}
      <ProblemAlert problem={problemFromError(list.error) ?? action.problem} />
      <ListCard scroll>
        <ListTable columns={columnSpec}>
          <TableHeader>
            <TableRow>
              <TableHead>{t('inventory.stockOuts.chargeList.person')}</TableHead>
              <TableHead>{t('inventory.stockOuts.columns.location')}</TableHead>
              <TableHead>{t('inventory.stockOuts.columns.product')}</TableHead>
              <TableHead>{t('inventory.stockOuts.columns.outAt')}</TableHead>
              <TableHead>{t('inventory.stockOuts.chargeList.why')}</TableHead>
              <TableHead>{t('inventory.stockOuts.chargeList.note')}</TableHead>
              <TableHead>{t('inventory.stockOuts.chargeList.by')}</TableHead>
              {props.canCancel ? <TableHead /> : null}
            </TableRow>
          </TableHeader>
          <TableBody>
            {list.isPending ? <SkeletonRows columns={columnSpec.length} /> : null}
            {rows.map((row) => (
              <TableRow key={row.id}>
                <TableCell>{row.userName}</TableCell>
                <TableCell>{row.warehouseName}</TableCell>
                <TruncateCell text={`${row.sku} ${row.name}`}>
                  <span className="font-mono text-muted-foreground">{row.sku}</span> {row.name}
                </TruncateCell>
                <TableCell className="font-mono">{formatUbMinute(row.outAt)}</TableCell>
                <TableCell>
                  <div className="flex flex-wrap gap-1">
                    {row.peak ? (
                      <Badge variant="destructive">{t('inventory.stockOuts.times.peak')}</Badge>
                    ) : null}
                    {row.late ? (
                      <Badge variant="warning">{t('inventory.stockOuts.late')}</Badge>
                    ) : null}
                  </div>
                </TableCell>
                <TruncateCell text={row.note ?? ''}>{row.note ?? t('common.none')}</TruncateCell>
                <TableCell>{row.createdByName ?? t('common.none')}</TableCell>
                {props.canCancel ? (
                  <TableCell>
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={t('inventory.stockOuts.charge.cancel', { name: row.userName })}
                      disabled={mutations.cancel.isPending}
                      onClick={() => cancel(row.id)}
                    >
                      <X />
                    </Button>
                  </TableCell>
                ) : null}
              </TableRow>
            ))}
          </TableBody>
        </ListTable>
        {!list.isPending && !list.error && rows.length === 0 ? (
          <EmptyState icon={UserX} title={t('inventory.stockOuts.chargeList.empty')} />
        ) : null}
      </ListCard>
    </>
  );
}
