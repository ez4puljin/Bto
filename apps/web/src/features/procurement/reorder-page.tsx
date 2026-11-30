import { ChevronDown, ChevronRight, PackageSearch } from 'lucide-react';
import { Fragment, useDeferredValue, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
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
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useCategories } from '@/features/catalog/api';
import { useWarehouses } from '@/features/identity/api';
import type { ColumnSpec } from '@/lib/column-layout';
import { formatUbDateTime } from '@/lib/dayjs';
import { formatCount, formatQty } from '@/lib/money';
import { problemFromError } from '@/lib/problem';
import { useSetParam } from '@/lib/search-params';
import { useSupplierCandidates } from './api';
import {
  REORDER_STATUS_FILTERS,
  type ReorderLocationRow,
  type ReorderRow,
  type ReorderStatus,
  type ReorderStatusFilter,
  useReorder,
} from './reorder-api';

const idOf = (value: string | null) => {
  const id = Number.parseInt(value ?? '', 10);
  return Number.isSafeInteger(id) && id > 0 ? id : undefined;
};

const isStatusFilter = (value: string | null): value is ReorderStatusFilter =>
  REORDER_STATUS_FILTERS.some((status) => status === value);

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
];

/**
 * «Захиалах барааны хяналт» (ADR-0257, phase 1 of the owner's smart ordering): the buyer's window
 * kept open all day. Every product's stock over all locations, one location or the supermarket's,
 * with what is being prepared, what is free and what is on the way; out of stock and running low
 * first. With several locations a row opens one line per location under it. Read-only; it
 * refreshes itself every 15 seconds while the tab is in view.
 */
export function ReorderPage() {
  const { t } = useTranslation();
  const [params] = useSearchParams();
  const setParam = useSetParam();
  const warehouses = useWarehouses();
  const categories = useCategories();
  const suppliers = useSupplierCandidates();
  const storesOnly = params.get('stores') === '1';
  const warehouseId = idOf(params.get('warehouse'));
  const rawStatus = params.get('status');
  const status: ReorderStatusFilter = isStatusFilter(rawStatus) ? rawStatus : 'ATTENTION';
  const supplierId = idOf(params.get('supplier'));
  const categoryId = idOf(params.get('category'));
  const [search, setSearch] = useState(params.get('q') ?? '');
  const q = useDeferredValue(search.trim());
  const [open, setOpen] = useState<ReadonlySet<number>>(new Set());

  const reorder = useReorder({ warehouseId, storesOnly, status, supplierId, categoryId, q });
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
          ? counts.OUT + counts.LOW + counts.OK
          : counts[value];
  const narrowed =
    warehouseId !== undefined ||
    storesOnly ||
    supplierId !== undefined ||
    categoryId !== undefined ||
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

  const figures = (row: ReorderRow | ReorderLocationRow, unit: string) => (
    <>
      <TableCell className="text-right font-mono">{qty(row.onHand, unit)}</TableCell>
      <TableCell className="text-right font-mono">{qty(row.reserved, unit)}</TableCell>
      <TableCell className="text-right font-mono font-medium">{qty(row.available, unit)}</TableCell>
      <TableCell className="text-right font-mono">{qty(row.onTheWay, unit)}</TableCell>
      <TableCell className="text-right font-mono">
        {row.minQty === null ? t('common.none') : qty(row.minQty, unit)}
      </TableCell>
      <TableCell className="text-right font-mono">{qty(row.monthlySales, unit)}</TableCell>
      <TableCell className="text-right font-mono">
        {row.daysLeft === null ? t('common.none') : formatQty(row.daysLeft)}
      </TableCell>
      <TableCell>
        <Badge variant={BADGE[row.status]}>{t(`procurement.reorder.statuses.${row.status}`)}</Badge>
      </TableCell>
    </>
  );

  return (
    <div>
      <PageHeader
        title={t('procurement.reorder.title')}
        description={t('procurement.reorder.intro')}
      />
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
            {' · '}
            {t('procurement.reorder.salesWindow', {
              from: first.salesFrom,
              to: first.salesTo,
              days: first.salesDays,
              attention: first.attentionDays,
            })}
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
      <ProblemAlert problem={problemFromError(reorder.error)} onRetry={reorder.refetch} />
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
                      <Link
                        to={`/inventory/stock/${row.productId}`}
                        className="text-link underline-offset-4 hover:underline"
                      >
                        <span className="font-mono text-muted-foreground">{row.sku}</span>{' '}
                        {row.name}
                      </Link>
                    </TruncateCell>
                    <TruncateCell text={row.mainSupplierName ?? t('common.none')} />
                    {figures(row, row.baseUnitName)}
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
    </div>
  );
}
