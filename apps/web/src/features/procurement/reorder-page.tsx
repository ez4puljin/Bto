import { ChevronDown, ChevronRight, MoreHorizontal, PackageSearch } from 'lucide-react';
import { Fragment, useDeferredValue, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import { useHasPermission } from '@/app/auth-context';
import { Combobox } from '@/components/combobox';
import {
  EmptyState,
  FilterBar,
  FilterToggle,
  ListCard,
  ListTable,
  LoadMore,
  SearchField,
  SkeletonRows,
  TruncateCell,
} from '@/components/list';
import { NativeSelect } from '@/components/native-select';
import { PageHeader } from '@/components/page-header';
import { ProblemAlert } from '@/components/problem-alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useCategories } from '@/features/catalog/api';
import { useWarehouses } from '@/features/identity/api';
import type { ColumnSpec } from '@/lib/column-layout';
import { formatUbDateTime, formatUbMinute } from '@/lib/dayjs';
import { formatCount, formatQty, formatTugrik } from '@/lib/money';
import { problemFromError } from '@/lib/problem';
import { useSetParam } from '@/lib/search-params';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import { useSupplierCandidates } from './api';
import { LateBadge } from './delivery-time';
import { usePurchasePlanMonth } from './plan-api';
import { ReorderAlertsPanel } from './reorder-alerts';
import {
  PRODUCT_ALERT_KINDS,
  type ProductAlertKind,
  REORDER_STATUS_FILTERS,
  type ReorderLocationRow,
  type ReorderRow,
  type ReorderStatus,
  type ReorderStatusFilter,
  useReorder,
  useReorderDecisions,
} from './reorder-api';
import {
  type DecisionProduct,
  NeverOrderDialog,
  NeverOrderedList,
  OrderDecisionDialog,
} from './reorder-decisions';
import { BulkAddDialog } from './reorder-bulk';

const idOf = (value: string | null) => {
  const id = Number.parseInt(value ?? '', 10);
  return Number.isSafeInteger(id) && id > 0 ? id : undefined;
};

const isStatusFilter = (value: string | null): value is ReorderStatusFilter =>
  REORDER_STATUS_FILTERS.some((status) => status === value);

const alertOf = (value: string | null): ProductAlertKind | undefined =>
  PRODUCT_ALERT_KINDS.find((kind) => kind === value);

const BADGE: Record<ReorderStatus, 'destructive' | 'warning' | 'success'> = {
  OUT: 'destructive',
  LOW: 'warning',
  OK: 'success',
};

// One entry per cell of a row (ADR-0119): the opener, the product, the supplier, the seven
// figures and the status. On a narrower window the reserved quantity and the minimum leave first,
// then the supplier (ADR-0201).
const COLUMNS: readonly ColumnSpec[] = [
  { key: 'open', kind: 'icon', width: 2.5 },
  { key: 'product', kind: 'text', weight: 3, min: 12 },
  { key: 'supplier', kind: 'text', weight: 1, min: 8, drop: 2 },
  { key: 'onHand', kind: 'qty', width: 6.5 },
  { key: 'reserved', kind: 'qty', width: 6.5, drop: 1 },
  { key: 'available', kind: 'qty', width: 6.5 },
  { key: 'onTheWay', kind: 'qty', width: 6.5 },
  { key: 'min', kind: 'qty', width: 6.5, drop: 1 },
  { key: 'monthlySales', kind: 'qty', width: 6.5 },
  { key: 'daysLeft', kind: 'count', width: 4.5 },
  { key: 'status', kind: 'status' },
  { key: 'suggestion', kind: 'qty', width: 7.5 },
  { key: 'actions', kind: 'actions', actions: 1 },
];

type DecisionDialog =
  | { kind: 'order' | 'skip' | 'never'; product: DecisionProduct }
  | { kind: 'bulk'; supplierId: number };

/**
 * «Захиалах барааны хяналт» (ADR-0257, ADR-0258: smart ordering phases 1 and 2): the buyer's window
 * kept open all day. Every product's stock over all locations, one location or the supermarket's,
 * with what is being prepared, what is free and what is on the way, and the quantity suggested over
 * every location; out of stock and running low first. With several locations a row opens one line
 * per location under it. It refreshes itself every 15 seconds while the tab is in view. A second
 * tab lists the products never ordered again.
 */
export function ReorderPage() {
  const { t } = useTranslation();
  const [params] = useSearchParams();
  const setParam = useSetParam();
  const tab = params.get('tab') === 'never' ? 'never' : 'window';
  return (
    <div>
      <PageHeader
        title={t('procurement.reorder.title')}
        description={t('procurement.reorder.intro')}
      />
      <Tabs value={tab} onValueChange={(next) => setParam('tab', next === 'never' ? next : null)}>
        <TabsList aria-label={t('procurement.reorder.tabs.label')} className="mb-4">
          <TabsTrigger value="window">{t('procurement.reorder.tabs.window')}</TabsTrigger>
          <TabsTrigger value="never">{t('procurement.reorder.tabs.never')}</TabsTrigger>
        </TabsList>
        <TabsContent value="window">
          <ReorderWindow />
        </TabsContent>
        <TabsContent value="never">
          <NeverOrderedList />
        </TabsContent>
      </Tabs>
    </div>
  );
}

/**
 * The window itself, with the decisions per row (ADR-0258): a row's menu opens «Захиалах», «Энэ
 * удаа захиалахгүй» (and «Буцаах» of one), «Огт захиалахгүй». A dialog keeps a snapshot of its
 * product, outside the rows, so the 15 s refresh never sweeps it away.
 */
function ReorderWindow() {
  const { t } = useTranslation();
  const [params] = useSearchParams();
  const setParam = useSetParam();
  const mayEdit = useHasPermission('procurement.orders.edit');
  const mayPrices = useHasPermission('procurement.prices.read');
  const decisions = useReorderDecisions();
  const undo = useAction();
  const [dialog, setDialog] = useState<DecisionDialog | null>(null);
  const warehouses = useWarehouses();
  const categories = useCategories();
  const suppliers = useSupplierCandidates();
  const storesOnly = params.get('stores') === '1';
  const warehouseId = idOf(params.get('warehouse'));
  const rawStatus = params.get('status');
  const status: ReorderStatusFilter = isStatusFilter(rawStatus) ? rawStatus : 'ATTENTION';
  const supplierId = idOf(params.get('supplier'));
  const categoryId = idOf(params.get('category'));
  // An alert line chosen in «Анхааруулга» (ADR-0260): its products, whatever their status.
  const alert = alertOf(params.get('alert'));
  const [search, setSearch] = useState(params.get('q') ?? '');
  const q = useDeferredValue(search.trim());
  const [open, setOpen] = useState<ReadonlySet<number>>(new Set());

  const reorder = useReorder({
    warehouseId,
    storesOnly,
    status: alert === undefined ? status : 'ALL',
    supplierId,
    categoryId,
    q,
    ...(alert === undefined ? {} : { alert }),
  });
  const pages = reorder.data?.pages ?? [];
  const first = pages[0];
  const rows = pages.flatMap((page) => page.data);
  const several = first !== undefined && first.locations.length > 1;
  const locationName = new Map(first?.locations.map((row) => [row.id, row.name]));

  const locationOptions = (warehouses.data ?? [])
    .filter(
      (row) =>
        row.status === 'ACTIVE' &&
        (storesOnly ? row.kind === 'STORE' : row.kind === 'WHOLESALE' || row.kind === 'STORE'),
    )
    .map((row) => ({ value: String(row.id), label: row.name, keys: [row.code] }));
  const counts = first?.counts;
  const countOf = (value: ReorderStatusFilter) =>
    counts === undefined
      ? undefined
      : value === 'ATTENTION'
        ? counts.OUT + counts.LOW
        : value === 'ALL'
          ? counts.OUT + counts.LOW + counts.OK + (first?.skipped ?? 0)
          : counts[value];
  const narrowed =
    warehouseId !== undefined ||
    storesOnly ||
    supplierId !== undefined ||
    categoryId !== undefined ||
    alert !== undefined ||
    q !== '';

  const toggle = (productId: number) =>
    setOpen((previous) => {
      const next = new Set(previous);
      if (next.has(productId)) next.delete(productId);
      else next.add(productId);
      return next;
    });

  const qty = (value: string, unit: string) =>
    t('inventory.qtyWithUnit', { qty: formatQty(value), unit });

  const productOf = (row: ReorderRow): DecisionProduct => ({
    productId: row.productId,
    sku: row.sku,
    name: row.name,
  });
  const leadBasis = (row: ReorderRow) =>
    row.lead.samples > 0
      ? t('procurement.reorder.leadLearned', { count: row.lead.samples })
      : t('procurement.reorder.leadDefault');
  const unskip = (row: ReorderRow) => {
    const skip = row.skip;
    if (!skip) return;
    void undo.run(async () => {
      await decisions.unskip.mutateAsync({ productId: row.productId, orderId: skip.orderId });
      toast.success(t('procurement.reorder.dialog.unskipped', { number: skip.orderNumber }));
    });
  };

  const figures = (
    row: ReorderRow | ReorderLocationRow,
    unit: string,
    arrival: ReorderRow['arrival'] = null,
  ) => (
    <>
      <TableCell className="text-right font-mono">{qty(row.onHand, unit)}</TableCell>
      <TableCell className="text-right font-mono">{qty(row.reserved, unit)}</TableCell>
      <TableCell className="text-right font-mono font-medium">{qty(row.available, unit)}</TableCell>
      <TableCell className="text-right font-mono">
        {qty(row.onTheWay, unit)}
        {/* The earliest expected delivery of what is on the way (ADR-0259). */}
        {arrival ? (
          <span className="flex flex-wrap items-center justify-end gap-1 font-sans text-[0.6875rem] text-muted-foreground">
            {t('procurement.reorder.arrival', {
              date: formatUbMinute(arrival.expectedAt).slice(5, 10),
            })}
            {arrival.late ? <LateBadge /> : null}
          </span>
        ) : null}
      </TableCell>
      <TableCell className="text-right font-mono">
        {row.minQty === null ? t('common.none') : qty(row.minQty, unit)}
      </TableCell>
      <TableCell
        className="text-right font-mono"
        title={
          'rate' in row
            ? t('procurement.reorder.rateTitle', {
                stocked: row.rate.stockedDays,
                trend: formatQty(row.rate.trend),
                season: formatQty(row.rate.season),
              })
            : undefined
        }
      >
        {qty(row.monthlySales, unit)}
      </TableCell>
      <TableCell className="text-right font-mono">
        {row.daysLeft === null ? t('common.none') : formatQty(row.daysLeft)}
        {/* What is on the way counted in too (ADR-0266). */}
        {row.daysWithIncoming !== null && row.daysWithIncoming !== row.daysLeft ? (
          <span className="block font-sans text-[0.6875rem] text-muted-foreground">
            {t('procurement.reorder.withIncoming', { days: formatQty(row.daysWithIncoming) })}
          </span>
        ) : null}
      </TableCell>
      <TableCell>
        <Badge variant={BADGE[row.status]}>{t(`procurement.reorder.statuses.${row.status}`)}</Badge>
      </TableCell>
    </>
  );

  return (
    <div>
      <ReorderAlertsPanel active={alert} onFilter={(kind) => setParam('alert', kind)} />
      <FilterBar>
        <Combobox
          aria-label={t('procurement.reorder.location')}
          emptyLabel={t('procurement.reorder.allLocations')}
          value={warehouseId === undefined ? '' : String(warehouseId)}
          options={locationOptions}
          onChange={(value) => setParam('warehouse', value)}
        />
        <FilterToggle
          label={t('procurement.reorder.storesOnly')}
          checked={storesOnly}
          onCheckedChange={(checked) => {
            const chosen = (warehouses.data ?? []).find((row) => row.id === warehouseId);
            if (checked && chosen !== undefined && chosen.kind !== 'STORE') {
              setParam('warehouse', null);
            }
            setParam('stores', checked ? '1' : null);
          }}
        />
        <NativeSelect
          variant="filter"
          aria-label={t('procurement.reorder.status')}
          disabled={alert !== undefined}
          value={status}
          onChange={(event) =>
            setParam('status', event.target.value === 'ATTENTION' ? null : event.target.value)
          }
        >
          {REORDER_STATUS_FILTERS.map((value) => {
            const count = countOf(value);
            const label = t(`procurement.reorder.statuses.${value}`);
            return (
              <option key={value} value={value}>
                {count === undefined
                  ? label
                  : t('procurement.reorder.statusOption', { label, count: formatCount(count) })}
              </option>
            );
          })}
        </NativeSelect>
        <Combobox
          aria-label={t('procurement.reorder.supplier')}
          emptyLabel={t('procurement.reorder.allSuppliers')}
          value={supplierId === undefined ? '' : String(supplierId)}
          options={(suppliers.data ?? []).map((row) => ({
            value: String(row.id),
            label: row.name,
            keys: [row.code],
          }))}
          onChange={(value) => setParam('supplier', value)}
        />
        <Combobox
          aria-label={t('procurement.reorder.category')}
          emptyLabel={t('procurement.reorder.allCategories')}
          value={categoryId === undefined ? '' : String(categoryId)}
          options={(categories.data ?? []).map((row) => ({
            value: String(row.id),
            label: row.name,
          }))}
          onChange={(value) => setParam('category', value)}
        />
        <SearchField
          aria-label={t('procurement.reorder.search')}
          placeholder={t('procurement.reorder.searchPlaceholder')}
          value={search}
          onChange={(event) => {
            setSearch(event.target.value);
            setParam('q', event.target.value.trim());
          }}
        />
      </FilterBar>
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 text-[0.8125rem] text-muted-foreground">
        {first ? (
          <p>
            {t('procurement.reorder.counts', {
              out: formatCount(first.counts.OUT),
              low: formatCount(first.counts.LOW),
              ok: formatCount(first.counts.OK),
            })}
            {first.skipped > 0
              ? ` · ${t('procurement.reorder.skippedCount', { count: formatCount(first.skipped) })}`
              : null}
            {' · '}
            {t('procurement.reorder.salesWindowSmart', {
              from: first.salesFrom,
              to: first.salesTo,
              days: first.salesDays,
            })}{' '}
            {t('procurement.reorder.targetWindowSmart')}
          </p>
        ) : (
          <span />
        )}
        {reorder.dataUpdatedAt > 0 ? (
          <span aria-live="polite">
            {t('procurement.reorder.refreshed', {
              time: formatUbDateTime(reorder.dataUpdatedAt).slice(11),
            })}
          </span>
        ) : null}
      </div>
      {alert !== undefined || (supplierId !== undefined && mayEdit) ? (
        <div className="mb-3 flex flex-wrap items-center gap-2">
          {alert !== undefined ? (
            <>
              <Badge variant="secondary">
                {t('procurement.reorder.alerts.filtered', {
                  label: t(`procurement.reorder.alerts.kinds.${alert}`),
                })}
              </Badge>
              <Button size="sm" variant="ghost" onClick={() => setParam('alert', null)}>
                {t('procurement.reorder.alerts.clearFilter')}
              </Button>
            </>
          ) : null}
          {supplierId !== undefined && mayEdit ? (
            // «Саналыг захиалгад нэмэх» (ADR-0260): the chosen supplier's suggestions at once.
            <Button
              size="sm"
              className="ml-auto"
              onClick={() => setDialog({ kind: 'bulk', supplierId })}
            >
              {t('procurement.reorder.bulk.button')}
            </Button>
          ) : null}
        </div>
      ) : null}
      {supplierId !== undefined && mayPrices ? <PlanLine supplierId={supplierId} /> : null}
      <ProblemAlert problem={problemFromError(reorder.error)} onRetry={reorder.refetch} />
      <ProblemAlert problem={undo.problem} />
      <ListCard scroll>
        <ListTable columns={COLUMNS}>
          <TableHeader>
            <TableRow>
              <TableHead aria-hidden />
              <TableHead>{t('procurement.reorder.columns.product')}</TableHead>
              <TableHead>{t('procurement.reorder.columns.supplier')}</TableHead>
              <TableHead className="text-right">
                {t('procurement.reorder.columns.onHand')}
              </TableHead>
              <TableHead className="text-right">
                {t('procurement.reorder.columns.reserved')}
              </TableHead>
              <TableHead className="text-right">
                {t('procurement.reorder.columns.available')}
              </TableHead>
              <TableHead className="text-right">
                {t('procurement.reorder.columns.onTheWay')}
              </TableHead>
              <TableHead className="text-right">{t('procurement.reorder.columns.min')}</TableHead>
              <TableHead className="text-right leading-tight whitespace-normal">
                {t('procurement.reorder.columns.monthlySales')}
              </TableHead>
              <TableHead className="text-right leading-tight whitespace-normal">
                {t('procurement.reorder.columns.daysLeft')}
              </TableHead>
              <TableHead>{t('procurement.reorder.columns.status')}</TableHead>
              <TableHead className="text-right leading-tight whitespace-normal">
                {t('procurement.reorder.columns.suggestion')}
              </TableHead>
              <TableHead>
                <span className="sr-only">{t('common.actions')}</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {reorder.isPending ? <SkeletonRows columns={COLUMNS.length} /> : null}
            {rows.map((row) => {
              const expandable = several && row.locations.length > 0;
              const expanded = expandable && open.has(row.productId);
              const label = `${row.sku} ${row.name}`;
              return (
                <Fragment key={row.productId}>
                  <TableRow
                    className={expandable ? 'cursor-pointer' : undefined}
                    onClick={(event) => {
                      if (!expandable) return;
                      if (event.target instanceof Element && event.target.closest('a, button')) {
                        return;
                      }
                      toggle(row.productId);
                    }}
                  >
                    <TableCell className="pr-0">
                      {expandable ? (
                        <button
                          type="button"
                          className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-accent touch:size-11"
                          aria-expanded={expanded}
                          aria-label={t(
                            expanded
                              ? 'procurement.reorder.collapse'
                              : 'procurement.reorder.expand',
                            { name: row.name },
                          )}
                          onClick={() => toggle(row.productId)}
                        >
                          {expanded ? (
                            <ChevronDown className="size-4" />
                          ) : (
                            <ChevronRight className="size-4" />
                          )}
                        </button>
                      ) : null}
                    </TableCell>
                    <TruncateCell text={label}>
                      <span className="flex items-center gap-1.5">
                        <Link
                          to={`/inventory/stock/${row.productId}`}
                          className="min-w-0 truncate text-link underline-offset-4 hover:underline"
                        >
                          <span className="font-mono text-muted-foreground">{row.sku}</span>{' '}
                          {row.name}
                        </Link>
                        {row.skip ? (
                          <Badge
                            variant="warning"
                            title={t('procurement.reorder.skipTitle', {
                              number: row.skip.orderNumber,
                              reason: row.skip.reason,
                            })}
                          >
                            {t('procurement.reorder.skipBadge')}
                          </Badge>
                        ) : null}
                      </span>
                    </TruncateCell>
                    <TruncateCell text={row.mainSupplierName ?? t('common.none')}>
                      <span className="flex min-w-0 flex-col">
                        <span className="truncate">{row.mainSupplierName ?? t('common.none')}</span>
                        {row.mainSupplierId !== null ? (
                          <span
                            className="truncate text-[0.6875rem] text-muted-foreground"
                            title={t('procurement.reorder.leadTitle', {
                              days: row.lead.days,
                              basis: leadBasis(row),
                            })}
                          >
                            {t('procurement.reorder.leadFull', {
                              days: row.lead.days,
                              cycle: row.lead.cycleDays,
                              safety: row.lead.safetyDays,
                            })}
                          </span>
                        ) : null}
                      </span>
                    </TruncateCell>
                    {figures(row, row.baseUnitName, row.arrival)}
                    <TableCell className="text-right font-mono font-medium">
                      {row.suggestion.unit === null
                        ? t('common.none')
                        : qty(row.suggestion.qty, row.suggestion.unit.name)}
                      {row.suggestion.overMax ? (
                        <span
                          className="block font-sans text-[0.6875rem] font-normal text-warning"
                          title={t('procurement.reorder.overMaxTitle')}
                        >
                          {t('procurement.reorder.overMax')}
                        </span>
                      ) : null}
                    </TableCell>
                    <TableCell className="py-1 text-right">
                      {mayEdit ? (
                        <DropdownMenu modal={false}>
                          <DropdownMenuTrigger asChild>
                            <button
                              type="button"
                              className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-accent touch:size-11"
                              aria-label={t('procurement.reorder.actions.menu', {
                                name: row.name,
                              })}
                            >
                              <MoreHorizontal className="size-4" />
                            </button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            <DropdownMenuItem
                              onSelect={() => setDialog({ kind: 'order', product: productOf(row) })}
                            >
                              {t('procurement.reorder.actions.order')}
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              onSelect={() => setDialog({ kind: 'skip', product: productOf(row) })}
                            >
                              {t('procurement.reorder.actions.skip')}
                            </DropdownMenuItem>
                            {row.skip ? (
                              <DropdownMenuItem onSelect={() => unskip(row)}>
                                {t('procurement.reorder.actions.undo', {
                                  number: row.skip.orderNumber,
                                })}
                              </DropdownMenuItem>
                            ) : null}
                            <DropdownMenuSeparator />
                            <DropdownMenuItem
                              onSelect={() => setDialog({ kind: 'never', product: productOf(row) })}
                            >
                              {t('procurement.reorder.actions.never')}
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      ) : null}
                    </TableCell>
                  </TableRow>
                  {expanded
                    ? row.locations.map((line) => (
                        <TableRow
                          key={`${row.productId}:${line.warehouseId}`}
                          className="bg-fill/40"
                        >
                          <TableCell />
                          <TruncateCell
                            className="pl-8 text-muted-foreground"
                            text={locationName.get(line.warehouseId) ?? String(line.warehouseId)}
                          />
                          <TableCell />
                          {figures(line, row.baseUnitName)}
                          <TableCell />
                          <TableCell />
                        </TableRow>
                      ))
                    : null}
                </Fragment>
              );
            })}
          </TableBody>
        </ListTable>
        {!reorder.isPending && !reorder.error && rows.length === 0 ? (
          <EmptyState
            icon={PackageSearch}
            title={t(
              narrowed || status !== 'ATTENTION'
                ? 'procurement.reorder.emptyFiltered'
                : 'procurement.reorder.empty',
            )}
          />
        ) : null}
        <LoadMore query={reorder} />
      </ListCard>
      <Dialog open={dialog !== null} onOpenChange={(open) => (open ? undefined : setDialog(null))}>
        {dialog?.kind === 'bulk' ? (
          <BulkAddDialog
            key={`bulk:${dialog.supplierId}`}
            supplierId={dialog.supplierId}
            onClose={() => setDialog(null)}
          />
        ) : dialog?.kind === 'never' ? (
          <NeverOrderDialog product={dialog.product} onClose={() => setDialog(null)} />
        ) : dialog ? (
          <OrderDecisionDialog
            key={`${dialog.kind}:${dialog.product.productId}`}
            product={dialog.product}
            mode={dialog.kind}
            onClose={() => setDialog(null)}
          />
        ) : null}
      </Dialog>
    </div>
  );
}

/**
 * The chosen supplier's plan this month (ADR-0259), for price readers: «Энэ сарын төлөвлөгөө: X ₮ ·
 * Биелэлт Y%», or «Сарын төлөвлөгөө оруулаагүй».
 */
function PlanLine({ supplierId }: { supplierId: number }) {
  const { t } = useTranslation();
  const plan = usePurchasePlanMonth({ supplierId });
  const row = plan.data?.rows.find((candidate) => candidate.supplierId === supplierId);
  if (!row) return null;
  return (
    <p className="mb-3 text-[0.8125rem]">
      {row.plan === null ? (
        <span className="text-muted-foreground">{t('procurement.reorder.noPlan')}</span>
      ) : row.receivedPct === null ? (
        t('procurement.reorder.planLineNoPct', { plan: formatTugrik(row.plan) })
      ) : (
        t('procurement.reorder.planLine', { plan: formatTugrik(row.plan), pct: row.receivedPct })
      )}
    </p>
  );
}
