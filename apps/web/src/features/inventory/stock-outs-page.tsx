import { keepPreviousData, useInfiniteQuery } from '@tanstack/react-query';
import type { paths } from '@tugeel/api-client';
import { STOCK_DECISION_LIMITS } from '@tugeel/shared/pos';
import type { TFunction } from 'i18next';
import { PackageX, Settings2, ShoppingCart, UserX } from 'lucide-react';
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
import { SelectionBar } from '@/components/selection-bar';
import { ProblemAlert } from '@/components/problem-alert';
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
import { useStockOutMutations } from './stock-outs-api';
import { HallUnsentList } from './hall-unsent-list';
import { Charged, OverstockList } from './overstock-list';
import { StockDecisionDialog } from './stock-decision-dialog';
import { useStockDecisionMutations } from './stock-decisions-api';
import { StockDecisionsList } from './stock-decisions-list';
import { StockOutRulesDialog } from './stock-outs-dialogs';

type Report =
  paths['/api/v1/reports/stock-outs']['get']['responses'][200]['content']['application/json'];
type Row = Report['rows'][number];
type Query = NonNullable<paths['/api/v1/reports/stock-outs']['get']['parameters']['query']>;

const VIEWS = ['current', 'unsent', 'history', 'overstock', 'charges'] as const;
/** What only whoever decides on them reads (`pos.stockouts.charge`, ADR-0395). */
const DECIDER_VIEWS: readonly View[] = ['overstock', 'charges'];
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
 * outages of the last days and when the goods came back. The floor organiser says here who answers
 * for a hall's outage (ADR-0395); «Илүү нөөц» and «Хариуцлага» are theirs.
 */
export function StockOutsPage() {
  const { t } = useTranslation();
  const [params] = useSearchParams();
  const setParam = useSetParam();
  const canDecide = useHasPermission('pos.stockouts.charge');
  const views = VIEWS.filter((value) => canDecide || !DECIDER_VIEWS.includes(value));
  const rawView = params.get('view');
  const view: View = views.find((value) => value === rawView) ?? 'current';
  const rawTime = params.get('time');
  const time: Time = rawTime === 'peak' || rawTime === 'normal' ? rawTime : 'all';
  const undecided = canDecide && params.get('undecided') === '1';
  const canSetRules = useHasPermission('pos.manage');
  const [rulesOpen, setRulesOpen] = useState(false);
  const [deciding, setDeciding] = useState<Row | null>(null);
  const canOrder = useHasPermission('pos.stockouts.order');
  const [ticked, setTicked] = useState<ReadonlyMap<string, Row>>(new Map());
  const mutations = useStockOutMutations();
  const { decide } = useStockDecisionMutations();
  const action = useAction();
  const rawDays = params.get('days');
  const days = rawDays === '7' || rawDays === '90' ? rawDays : '30';
  const location = params.get('location') ?? ALL;
  const [q, setQ] = useState(params.get('q') ?? '');
  const debounced = useDebounced(q.trim(), 300);
  const warehouseId = location === ALL ? undefined : Number.parseInt(location, 10);
  const history = view === 'history';
  // The others read their own report and draw their own list (ADR-0390, ADR-0395).
  const outages = view === 'current' || history;
  const report = useStockOuts(
    {
      view: history ? 'history' : 'current',
      ...(time === 'all' ? {} : { time }),
      ...(undecided ? { undecided: true } : {}),
      ...(history ? { days: DAY_NUMBERS[days] } : {}),
      ...(warehouseId !== undefined && Number.isSafeInteger(warehouseId) ? { warehouseId } : {}),
      ...(debounced ? { q: debounced } : {}),
    },
    outages,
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
  // Owner 2026-12-11: a hall's outage nobody has ordered is ticked and ordered from here; the ones
  // nobody decided on are ticked and closed as nobody's at once (ADR-0395).
  const mayOrder = (row: Row) => canOrder && !history && canOrderRow(row);
  const mayDecide = (row: Row) => canDecide && row.decidable && row.decision === null;
  const mayTick = (row: Row) => mayOrder(row) || mayDecide(row);
  const selectable = canDecide || (canOrder && !history);
  const tickable = rows.filter(mayTick);
  const toOrder = [...ticked.values()].filter(mayOrder);
  const toClose = [...ticked.values()].filter(mayDecide);
  const toggle = (row: Row, on: boolean) =>
    setTicked((current) => {
      const next = new Map(current);
      if (on) next.set(rowKey(row), row);
      else next.delete(rowKey(row));
      return next;
    });
  /** Another view or filter shows other rows: nothing stays ticked out of sight. */
  const filter = (key: string, value: string | null) => {
    setTicked(new Map());
    setParam(key, value);
  };
  const closeTicked = () =>
    void action.run(async () => {
      const items = toClose.slice(0, STOCK_DECISION_LIMITS.maxItems).map((row) => ({
        warehouseId: row.warehouseId,
        productId: row.productId,
        outAt: row.outAt,
      }));
      const { skipped } = await decide.mutateAsync({
        key: randomUuid(),
        body: { kind: 'OUTAGE', items, charges: [], note: null },
      });
      setTicked(new Map());
      toast.success(t('inventory.stockDecisions.closed', { count: items.length - skipped }));
    });
  const placeOrders = () =>
    void action.run(async () => {
      const byHall = new Map<number, Row[]>();
      for (const row of toOrder) {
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
    ...(allPlaces ? [{ key: 'location', kind: 'text', weight: 1, min: 8, drop: 4 } as const] : []),
    { key: 'product', kind: 'text', weight: 3, min: 12 },
    { key: 'outAt', kind: 'datetime', width: 10 },
    ...(history ? [{ key: 'backAt', kind: 'datetime', width: 10, drop: 3 } as const] : []),
    { key: 'duration', kind: 'status', width: 9 },
    { key: 'how', kind: 'status', drop: 2 },
    { key: 'min', kind: 'qty', width: 5, drop: 1 },
    { key: 'ordered', kind: 'qty', width: 7, drop: 5 },
    { key: 'home', kind: 'qty', width: 7, drop: 1 },
    { key: 'liability', kind: 'text', weight: 2, min: 10 },
  ];

  return (
    <div>
      <PageHeader
        title={t('inventory.stockOuts.title')}
        description={t(INTROS[view])}
        actions={
          canSetRules && outages ? (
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
      <Dialog open={deciding !== null} onOpenChange={(open) => (open ? null : setDeciding(null))}>
        {deciding ? (
          <StockDecisionDialog
            target={{
              kind: 'OUTAGE',
              warehouseId: deciding.warehouseId,
              warehouseName: deciding.warehouseName,
              productId: deciding.productId,
              productName: deciding.name,
              outAt: deciding.outAt,
              facts: outageFacts(t, deciding),
            }}
            onClose={() => setDeciding(null)}
          />
        ) : null}
      </Dialog>
      <FilterBar>
        <SegmentedControl
          name={t('inventory.stockOuts.viewLabel')}
          options={views}
          value={view}
          label={(value) => t(`inventory.stockOuts.views.${value}`)}
          onChange={(value) => {
            // Each list names its own places: the chosen one does not carry over.
            setParam('location', null);
            filter('view', value === 'current' ? null : value);
          }}
        />
        {history ? (
          <NativeSelect
            variant="filter"
            aria-label={t('inventory.stockOuts.daysLabel')}
            active={days !== '30'}
            value={days}
            onChange={(event) =>
              filter('days', event.target.value === '30' ? null : event.target.value)
            }
          >
            {DAYS.map((value) => (
              <option key={value} value={value}>
                {t('inventory.stockOuts.days', { count: DAY_NUMBERS[value] })}
              </option>
            ))}
          </NativeSelect>
        ) : null}
        {outages ? (
          <>
            <SegmentedControl
              name={t('inventory.stockOuts.timeLabel')}
              options={TIMES}
              value={time}
              label={(value) => t(`inventory.stockOuts.times.${value}`)}
              onChange={(value) => filter('time', value === 'all' ? null : value)}
            />
            {canDecide ? (
              <FilterToggle
                label={t('inventory.stockDecisions.undecided')}
                checked={undecided}
                onCheckedChange={(on) => filter('undecided', on ? '1' : null)}
              />
            ) : null}
          </>
        ) : null}
        {view === 'charges' ? null : (
          <SearchField
            aria-label={t('inventory.stockOuts.search')}
            placeholder={t('inventory.stockOuts.search')}
            value={q}
            onChange={(event) => {
              setQ(event.target.value);
              setParam('q', event.target.value.trim() || null);
            }}
          />
        )}
      </FilterBar>
      {outages && locations.length > 0 ? (
        <div className="mb-3">
          <SegmentedControl
            name={t('inventory.stockOuts.locationLabel')}
            options={locationOptions}
            value={locationOptions.includes(location) ? location : ALL}
            label={locationLabel}
            onChange={(value) => filter('location', value === ALL ? null : value)}
          />
        </div>
      ) : null}
      {outages ? <ProblemAlert problem={action.problem} /> : null}
      {view === 'unsent' ? <HallUnsentList q={debounced} /> : null}
      {view === 'overstock' ? <OverstockList q={debounced} /> : null}
      {view === 'charges' ? <StockDecisionsList /> : null}
      {outages ? (
        <>
          <ProblemAlert problem={problemFromError(report.error)} onRetry={report.refetch} />
          <ListCard scroll>
            <ListTable columns={columnSpec}>
              <TableHeader>
                <TableRow>
                  {selectable ? (
                    <TableHead>
                      <Checkbox
                        aria-label={t('inventory.stockOuts.unsent.selectAll')}
                        disabled={tickable.length === 0}
                        checked={
                          tickable.length > 0 && tickable.every((row) => ticked.has(rowKey(row)))
                            ? true
                            : ticked.size > 0
                              ? 'indeterminate'
                              : false
                        }
                        onCheckedChange={(checked) =>
                          setTicked(
                            checked === true
                              ? new Map(tickable.map((row) => [rowKey(row), row]))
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
                    tickable={mayTick(row)}
                    ticked={ticked.has(rowKey(row))}
                    onTick={(on) => toggle(row, on)}
                    allPlaces={allPlaces}
                    history={history}
                    onDecide={mayDecide(row) ? () => setDeciding(row) : null}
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
          <SelectionBar count={ticked.size} onClear={() => setTicked(new Map())}>
            {toOrder.length > 0 ? (
              <Button size="sm" onClick={placeOrders} disabled={mutations.order.isPending}>
                <ShoppingCart />
                {t('inventory.stockOuts.order.submit', { count: toOrder.length })}
              </Button>
            ) : null}
            {toClose.length > 0 ? (
              <Button size="sm" variant="outline" onClick={closeTicked} disabled={decide.isPending}>
                {t('inventory.stockDecisions.closeMany', { count: toClose.length })}
              </Button>
            ) : null}
          </SelectionBar>
        </>
      ) : null}
    </div>
  );
}

/** What each view lists, said under the page's title. */
const INTROS = {
  current: 'inventory.stockOuts.intro',
  history: 'inventory.stockOuts.intro',
  unsent: 'inventory.stockOuts.unsent.intro',
  overstock: 'inventory.stockDecisions.overstock.intro',
  charges: 'inventory.stockDecisions.list.intro',
} as const satisfies Record<View, string>;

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

/** «2 өдөр 5 цаг»: how long it was, or has been, out. */
function durationOf(t: TFunction, row: Row): string {
  if (row.hoursOut < 1) return t('inventory.stockOuts.lessThanHour');
  const days = Math.floor(row.hoursOut / 24);
  const hours = row.hoursOut % 24;
  return days === 0
    ? t('inventory.stockOuts.hours', { hours })
    : t('inventory.stockOuts.daysHours', { days, hours });
}

/** What the organiser weighs: since when it was out, and whether it had been ordered. */
function outageFacts(t: TFunction, row: Row): string[] {
  return [
    t('inventory.stockDecisions.outage.out', {
      at: formatUbMinute(row.outAt),
      duration: durationOf(t, row),
    }),
    row.orders.length === 0
      ? t('inventory.stockDecisions.outage.notOrdered')
      : t('inventory.stockDecisions.outage.ordered', {
          orders: row.orders
            .map((order) =>
              t('inventory.stockDecisions.outage.order', {
                number: order.number ?? order.id,
                at: formatUbMinute(order.createdAt),
              }),
            )
            .join(', '),
        }),
    ...(row.homeOnHand === null
      ? []
      : [
          t('inventory.stockDecisions.outage.home', {
            qty: formatQty(row.homeOnHand),
            unit: row.unit ?? '',
          }),
        ]),
  ];
}

function StockOutRow(props: {
  row: Row;
  selectable: boolean;
  tickable: boolean;
  ticked: boolean;
  onTick: (on: boolean) => void;
  allPlaces: boolean;
  history: boolean;
  onDecide: (() => void) | null;
}) {
  const { t } = useTranslation();
  const { row } = props;
  const qty = (value: string) =>
    t('inventory.qtyWithUnit', { qty: formatQty(value), unit: row.unit ?? '' });
  const stillOut = row.backAt === null;
  return (
    <TableRow>
      {props.selectable ? (
        <TableCell className="p-0 first:pl-0">
          {props.tickable ? (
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
          {durationOf(t, row)}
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
        <Liability row={row} onDecide={props.onDecide} />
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
    order.kind === 'PURCHASE'
      ? `/procurement/orders/${order.id}`
      : order.kind === 'RECEIPT'
        ? `/inventory/receipts/${order.id}`
        : `/sales/orders/${order.id}`;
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
 * Whether a hall's outage began in its peak hours or lasted past the restock hours (ADR-0337), and
 * who answers for it, or «Шийдэх» for the floor organiser (ADR-0395).
 */
function Liability(props: { row: Row; onDecide: (() => void) | null }) {
  const { t } = useTranslation();
  const { row } = props;
  if (row.warehouseKind !== 'STORE') return <>{t('common.none')}</>;
  return (
    <div className="flex flex-wrap items-center gap-1">
      {row.peak ? <Badge variant="destructive">{t('inventory.stockOuts.times.peak')}</Badge> : null}
      {row.late ? <Badge variant="warning">{t('inventory.stockOuts.late')}</Badge> : null}
      {row.decision ? <Charged names={row.decision.charged} /> : null}
      {props.onDecide ? (
        <Button variant="outline" size="sm" onClick={props.onDecide}>
          <UserX />
          {t('inventory.stockDecisions.decide')}
        </Button>
      ) : null}
    </div>
  );
}
