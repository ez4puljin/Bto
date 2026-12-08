import { ComingSoonNote } from '@/components/coming-soon';
import { BINS_SOON } from '@/lib/features';
import { Decimal } from '@tugeel/shared/money';
import type { TFunction } from 'i18next';
import { Boxes, Download, History, Printer, Sparkles } from 'lucide-react';
import { useDeferredValue, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams, useSearchParams } from 'react-router';
import { useHasPermission } from '@/app/auth-context';
import {
  ChevronHead,
  EmptyState,
  FilterBar,
  FilterToggle,
  LinkRow,
  ListCard,
  ListTable,
  LoadMore,
  RowActions,
  SearchField,
  SkeletonRows,
  TruncateCell,
} from '@/components/list';
import { NativeSelect } from '@/components/native-select';
import { PageHeader } from '@/components/page-header';
import { ProblemAlert } from '@/components/problem-alert';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useCategories } from '@/features/catalog/api';
import { categoryTree } from '@/features/catalog/category-tree';
import { ProductFilterMenu } from '@/features/catalog/product-filter-menu';
import {
  ProductFilterPanel,
  type ProductPanelSection,
} from '@/features/catalog/product-filter-panel';
import {
  activeFilterFields,
  type ProductFilters,
  readFilters,
  whereOf,
  writeFilters,
} from '@/features/catalog/product-filters';
import { listStageOf, PRODUCT_STAGES, STAGE_FILTER } from '@/features/catalog/product-stage';
import type { ColumnSpec } from '@/lib/column-layout';
import { formatUbDateTime, formatUbToday } from '@/lib/dayjs';
import { saveBlob } from '@/lib/download';
import { formatCount, formatQty, formatTugrik } from '@/lib/money';
import { problemFromError } from '@/lib/problem';
import { useSetParam } from '@/lib/search-params';
import { cn } from '@/lib/utils';
import {
  onHandIn,
  type ProductStock,
  STOCK_KINDS,
  useProductStock,
  useReconciliation,
  useStock,
  useStockWarehouses,
} from './api';
import { useWarehouseName, useWarehouseOptions } from './helpers';
import { WarehouseSelect } from './shared';
import { printSheet, type Sheet, sheetToXlsx } from './stock-list-export';
import { SimilarProductsDialog, StockReportMenu } from './similar-products-panel';

/**
 * The stock list's columns (ADR-0119); the value only for cost holders. «Боломжит үлдэгдэл» needs
 * 9rem for its head. A column per warehouse holding stock among the rows stands before the total
 * (owner 2026-11-20); a tablet upright lets the value go first, which the product's own stock page
 * shows (ADR-0201), and a long row of warehouses scrolls in its card.
 */
function stockColumns(warehouseIds: readonly number[], withCosts: boolean): ColumnSpec[] {
  return [
    { key: 'select', kind: 'check' },
    { key: 'sku', kind: 'code' },
    { key: 'product', kind: 'text', weight: 3, min: 11 },
    ...warehouseIds.map((id): ColumnSpec => ({ key: `w${id}`, kind: 'qty', width: 7 })),
    { key: 'onHand', kind: 'qty', width: 8.5 },
    { key: 'available', kind: 'qty', width: 9 },
    ...(withCosts ? [{ key: 'value', kind: 'money', drop: 1 } as const] : []),
    { key: 'actions', kind: 'actions', actions: 1 },
    { key: 'chevron', kind: 'chevron' },
  ];
}

/**
 * One product's stock by warehouse: three quantities, on hand, reserved and available (owner
 * 2026-12-08); what stands off the selling shelves (picked, damaged, returned, not yet shelved) is a
 * note under on hand only when there is some, so on hand − reserved and available still explain
 * each other. A tablet upright's card lets go of the reserved column; in half a row, beside the
 * shelves, the average cost goes too (ADR-0201).
 */
const WAREHOUSE_COLUMNS: readonly ColumnSpec[] = [
  { key: 'warehouse', kind: 'text', weight: 1, min: 6 },
  { key: 'onHand', kind: 'qty', width: 9 },
  { key: 'reserved', kind: 'qty', drop: 1 },
  { key: 'available', kind: 'qty', width: 9 },
  { key: 'avgCost', kind: 'money', width: 7, drop: 2 },
  { key: 'value', kind: 'money' },
];
/** Base units in the warehouse off its selling shelves, or null when every piece is on them. */
const offShelf = (row: { onHand: string; sellableOnHand: string }): string | null => {
  const off = new Decimal(row.onHand).minus(row.sellableOnHand);
  return off.gt(0) ? off.toFixed() : null;
};
function OffShelfNote({ row }: { row: { onHand: string; sellableOnHand: string } }) {
  const { t } = useTranslation();
  const off = offShelf(row);
  if (off === null) return null;
  return (
    <span className="block font-sans text-xs text-muted-foreground">
      {t('inventory.stock.offShelf', { qty: formatQty(off) })}
    </span>
  );
}
const WAREHOUSE_COLUMNS_NO_COSTS = WAREHOUSE_COLUMNS.filter(
  (column) => column.key !== 'avgCost' && column.key !== 'value',
);

/** The left panel's sections on the stock list (owner 2026-11-10): what says which products. */
const STOCK_PANEL_SECTIONS: readonly ProductPanelSection[] = [
  'category',
  'segment',
  'status',
  'supplier',
  'home',
  'stock',
];

const positiveId = (value: string | null) => {
  const id = Number.parseInt(value ?? '', 10);
  return Number.isSafeInteger(id) && id > 0 ? id : undefined;
};

/**
 * Stock by product (SPEC §5.4): search as in the catalog, or browse the products holding stock;
 * averages and values only for cost holders. Admins see a red banner when the last reconciliation
 * found the caches off the ledger. The left panel is the product list's (owner 2026-11-10):
 * category, segment, status, supplier, home warehouse and «in stock / out / at the minimum» in the
 * chosen warehouse; the server picks the products, so the count and «Цааш үзэх» stay right.
 */
export function StockPage() {
  const { t } = useTranslation();
  const canSeeCosts = useHasPermission('inventory.costs.manage');
  const isAdmin = useHasPermission('inventory.setup.manage');
  const [params, setParams] = useSearchParams();
  const setParam = useSetParam();
  const [search, setSearch] = useState(params.get('q') ?? '');
  const q = useDeferredValue(search.trim());
  const warehouseId = positiveId(params.get('warehouseId'));
  const categoryId = positiveId(params.get('category'));
  const stage = listStageOf(params.get('status'));
  const filters = useMemo(() => readFilters(params), [params]);
  // The stock choice counts in the warehouse the page shows (any selling one without a choice).
  const where = useMemo(
    () =>
      whereOf(
        filters.stock
          ? {
              ...filters,
              stock: { kind: filters.stock.kind, ...(warehouseId ? { warehouseId } : {}) },
            }
          : filters,
      ),
    [filters, warehouseId],
  );
  // «Зөвхөн үлдэгдэлтэй» gives way to a stock choice of the panel.
  const inStock = params.get('all') !== '1' && filters.stock === undefined;
  const warehouses = useWarehouseOptions(STOCK_KINDS);
  const categories = useCategories();
  const tree = useMemo(() => categoryTree(categories.data ?? []), [categories.data]);
  const stock = useStock({
    q,
    warehouseId,
    inStock,
    ...(categoryId ? { categoryId } : {}),
    ...(stage ? STAGE_FILTER[stage] : {}),
    ...(where ? { where } : {}),
    ...(filters.segment ? { segmentId: filters.segment } : {}),
  });
  const rows = useMemo(() => stock.data?.pages.flatMap((page) => page.data) ?? [], [stock.data]);
  const total = stock.data?.pages[0]?.total;
  const stockWarehouses = useStockWarehouses(rows);
  const warehouseName = useWarehouseName();
  const columns = useMemo(
    () => stockColumns(stockWarehouses, canSeeCosts),
    [stockWarehouses, canSeeCosts],
  );
  const [similarFor, setSimilarFor] = useState<number | undefined>();
  // Ticked products (owner 2026-12-03): the stock report of only those, from the filter bar.
  const [chosen, setChosen] = useState<ReadonlyMap<number, ProductStock>>(new Map());
  const toggle = (row: ProductStock, on: boolean) =>
    setChosen((previous) => {
      const next = new Map(previous);
      if (on) next.set(row.product.id, row);
      else next.delete(row.product.id);
      return next;
    });
  const chosenSheet = () =>
    stockSheet([...chosen.values()], stockWarehouses, warehouseName, canSeeCosts, t);
  const subtitle = () =>
    [
      formatUbToday(),
      warehouseId ? warehouseName(warehouseId) : t('inventory.allWarehouses'),
      t('inventory.stock.export.count', { count: chosen.size }),
    ].join(' · ');
  const ticked = rows.filter((row) => chosen.has(row.product.id)).length;
  const filtered = Boolean(q || categoryId || stage || activeFilterFields(filters).length > 0);

  const applyFilters = (next: ProductFilters) =>
    setParams(
      (previous) => {
        const written = writeFilters(previous, next);
        // A stock choice lists every product it keeps, not only those holding stock.
        if (next.stock) written.set('all', '1');
        return written;
      },
      { replace: true },
    );
  const clearFilters = () => {
    setSearch('');
    setParams(
      (previous) => {
        const kept = new URLSearchParams();
        for (const key of ['warehouseId', 'all']) {
          const value = previous.get(key);
          if (value) kept.set(key, value);
        }
        return kept;
      },
      { replace: true },
    );
  };

  return (
    <div>
      <PageHeader
        title={t('inventory.stock.title')}
        meta={
          typeof total === 'number' ? (
            <span className="tabular-nums">
              {t('catalog.products.count', { total: formatCount(total) })}
            </span>
          ) : null
        }
      />
      {isAdmin ? <DriftBanner /> : null}
      <div className="flex items-start gap-4">
        <ProductFilterPanel
          categories={categories.data ?? []}
          categoryId={categoryId}
          onCategory={(id) => setParam('category', id === undefined ? '' : String(id))}
          stages={PRODUCT_STAGES}
          stage={stage}
          onStage={(value) => setParam('status', value ?? '')}
          filters={filters}
          onChange={applyFilters}
          sections={STOCK_PANEL_SECTIONS}
          stockWarehouse={false}
        />
        <div className="min-w-0 flex-1">
          <FilterBar>
            <SearchField
              className="sm:w-60"
              aria-label={t('common.search')}
              placeholder={t('inventory.stock.searchPlaceholder')}
              value={search}
              onChange={(event) => {
                setSearch(event.target.value);
                setParam('q', event.target.value.trim());
              }}
            />
            <WarehouseSelect
              variant="filter"
              options={warehouses.options}
              value={warehouseId}
              emptyLabel={t('inventory.allWarehouses')}
              onChange={(id) => setParam('warehouseId', id === undefined ? '' : String(id))}
            />
            {/* The left side holds the category from `xl`; a narrow window keeps it here. */}
            <NativeSelect
              className="xl:hidden"
              variant="filter"
              aria-label={t('catalog.product.category')}
              value={categoryId === undefined ? '' : String(categoryId)}
              onChange={(event) => setParam('category', event.target.value)}
            >
              <option value="">{t('catalog.products.allCategories')}</option>
              {tree.map((node) => (
                <option key={node.category.id} value={String(node.category.id)}>
                  {node.path}
                </option>
              ))}
            </NativeSelect>
            <ProductFilterMenu filters={filters} onChange={applyFilters} />
            <FilterToggle
              label={t('inventory.stock.inStock')}
              checked={inStock}
              onCheckedChange={(checked) =>
                setParams(
                  (previous) => {
                    const next = new URLSearchParams(previous);
                    if (checked) {
                      next.delete('all');
                      next.delete('stock');
                    } else {
                      next.set('all', '1');
                    }
                    return next;
                  },
                  { replace: true },
                )
              }
            />
            {chosen.size > 0 ? (
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() =>
                    saveBlob(
                      sheetToXlsx(chosenSheet()),
                      `${t('inventory.stock.export.file')} ${formatUbToday()}.xlsx`,
                    )
                  }
                >
                  <Download />
                  {t('inventory.stock.export.excel', { count: chosen.size })}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => printSheet(chosenSheet(), subtitle())}
                >
                  <Printer />
                  {t('inventory.stock.export.print')}
                </Button>
                <StockReportMenu
                  productIds={[...chosen.keys()]}
                  labels={[...chosen.values()].map((row) => labelOf(row.product))}
                  trigger="button"
                  text={t('inventory.stock.report.chosen', { count: chosen.size })}
                />
                <Button type="button" variant="ghost" onClick={() => setChosen(new Map())}>
                  {t('common.clearSelection')}
                </Button>
              </div>
            ) : null}
          </FilterBar>
          <ProblemAlert problem={problemFromError(stock.error)} onRetry={stock.refetch} />
          <ListCard scroll beside>
            <ListTable columns={columns}>
              <TableHeader>
                <TableRow>
                  <TableHead>
                    <Checkbox
                      aria-label={t('common.selectAll')}
                      checked={
                        ticked > 0 && ticked === rows.length
                          ? true
                          : ticked > 0
                            ? 'indeterminate'
                            : false
                      }
                      disabled={rows.length === 0}
                      onCheckedChange={(checked) =>
                        setChosen((previous) => {
                          const next = new Map(previous);
                          for (const row of rows) {
                            if (checked === true) next.set(row.product.id, row);
                            else next.delete(row.product.id);
                          }
                          return next;
                        })
                      }
                    />
                  </TableHead>
                  <TableHead>{t('inventory.sku')}</TableHead>
                  <TableHead>{t('inventory.product')}</TableHead>
                  {/* The whole name, on several lines, each warehouse apart (owner 2026-12-03). */}
                  {stockWarehouses.map((id) => (
                    <TableHead
                      key={id}
                      className="h-auto border-l py-1.5 text-center leading-tight break-words whitespace-normal"
                    >
                      {warehouseName(id)}
                    </TableHead>
                  ))}
                  <TableHead className="border-l text-center">
                    {t('inventory.stock.onHand')}
                  </TableHead>
                  <TableHead className="border-l text-center">
                    {t('inventory.stock.available')}
                  </TableHead>
                  {canSeeCosts ? (
                    <TableHead className="border-l text-right">
                      {t('inventory.stock.value')}
                    </TableHead>
                  ) : null}
                  <TableHead>
                    <span className="sr-only">{t('common.actions')}</span>
                  </TableHead>
                  <ChevronHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {stock.isPending ? <SkeletonRows columns={columns.length} /> : null}
                {rows.map((row) => (
                  <LinkRow
                    key={row.product.id}
                    to={`/inventory/stock/${row.product.id}`}
                    selected={chosen.has(row.product.id)}
                  >
                    <TableCell className="p-0 first:pl-0">
                      {/* The whole cell ticks the row, its box in line with the header's. */}
                      <label className="flex cursor-pointer items-center py-2.5 pr-3 pl-5">
                        <Checkbox
                          aria-label={t('common.selectRow', { name: row.product.sku })}
                          checked={chosen.has(row.product.id)}
                          onCheckedChange={(checked) => toggle(row, checked === true)}
                        />
                      </label>
                    </TableCell>
                    <TableCell className="font-mono">{row.product.sku}</TableCell>
                    <TruncateCell text={row.product.name}>
                      <Link
                        to={`/inventory/stock/${row.product.id}`}
                        className="font-medium underline-offset-4 hover:underline"
                      >
                        {row.product.name}
                      </Link>
                    </TruncateCell>
                    {stockWarehouses.map((id) => {
                      const qty = onHandIn(row, id);
                      return (
                        <TableCell key={id} className="border-l text-center font-mono">
                          {qty === null ? null : (
                            <>
                              {formatQty(qty)}
                              <BoxesLine
                                onHand={qty}
                                boxFactor={row.boxFactor}
                                unit={row.product.baseUnitName}
                              />
                            </>
                          )}
                        </TableCell>
                      );
                    })}
                    <TableCell className="border-l text-center font-mono">
                      {t('inventory.qtyWithUnit', {
                        qty: formatQty(row.onHand),
                        unit: row.product.baseUnitName,
                      })}
                      <BoxesLine
                        onHand={row.onHand}
                        boxFactor={row.boxFactor}
                        unit={row.product.baseUnitName}
                      />
                    </TableCell>
                    <TableCell className="border-l text-center font-mono">
                      {formatQty(row.available)}
                      <BoxesLine
                        onHand={row.available}
                        boxFactor={row.boxFactor}
                        unit={row.product.baseUnitName}
                      />
                    </TableCell>
                    {canSeeCosts ? (
                      <TableCell className="border-l text-right font-mono">
                        {row.value === undefined ? t('common.none') : formatTugrik(row.value)}
                      </TableCell>
                    ) : null}
                    <RowActions>
                      <StockReportMenu
                        productIds={[row.product.id]}
                        label={`${row.product.sku} - ${row.product.name}`}
                        trigger="icon"
                        onSimilar={() => setSimilarFor(row.product.id)}
                      />
                    </RowActions>
                  </LinkRow>
                ))}
              </TableBody>
            </ListTable>
            {!stock.isPending && rows.length === 0 ? (
              <EmptyState
                icon={Boxes}
                title={t('inventory.stock.empty')}
                {...(filtered ? { onClearFilters: clearFilters } : {})}
              />
            ) : null}
            <LoadMore query={stock} />
          </ListCard>
        </div>
      </div>
      <SimilarProductsDialog productId={similarFor} onClose={() => setSimilarFor(undefined)} />
    </div>
  );
}

/** «SKU - name», the report's label of a product. */
function labelOf(product: { sku: string; name: string }): string {
  return `${product.sku} - ${product.name}`;
}

/**
 * A quantity in boxes and pieces under its pieces, in every quantity column (owner 2026-12-03): «3 хайрцаг 4 ш» by the
 * product's box; nothing without a box or under one box.
 */
function BoxesLine(props: {
  /** The quantity in base units: on hand, available or one warehouse's. */
  onHand: string;
  boxFactor?: string | null;
  unit: string;
}) {
  const { t } = useTranslation();
  const text = boxesText(props.onHand, props.boxFactor, props.unit, t);
  return text === null ? null : (
    <div className="text-xs leading-tight text-muted-foreground">{text}</div>
  );
}

function boxesText(
  qty: string,
  boxFactor: string | null | undefined,
  unit: string,
  t: TFunction,
): string | null {
  if (!boxFactor) return null;
  const factor = new Decimal(boxFactor);
  if (factor.lte(1)) return null;
  const onHand = new Decimal(qty);
  const boxes = onHand.div(factor).trunc();
  if (boxes.isZero()) return null;
  const pieces = onHand.minus(boxes.times(factor));
  return pieces.isZero()
    ? t('inventory.stock.boxes', { boxes: formatQty(boxes.toFixed()) })
    : t('inventory.stock.boxesAndPieces', {
        boxes: formatQty(boxes.toFixed()),
        pieces: formatQty(pieces.toFixed()),
        unit,
      });
}

/**
 * The ticked rows as the list shows them, for Excel and print (owner 2026-12-03): each quantity a
 * number, the boxes beside the balance; the warehouses the list shows that any ticked row holds.
 */
function stockSheet(
  rows: readonly ProductStock[],
  listWarehouses: readonly number[],
  warehouseName: (id: number) => string,
  withCosts: boolean,
  t: TFunction,
): Sheet {
  const held = new Set(
    rows.flatMap((row) => listWarehouses.filter((id) => onHandIn(row, id) !== null)),
  );
  const rest = [
    ...new Set(
      rows.flatMap((row) =>
        row.warehouses
          .filter((w) => !new Decimal(w.onHand).isZero() && !listWarehouses.includes(w.warehouseId))
          .map((w) => w.warehouseId),
      ),
    ),
  ];
  const warehouses = [...listWarehouses.filter((id) => held.has(id)), ...rest];
  const num = (value: string) => ({ n: new Decimal(value).toFixed() });
  const header = [
    t('inventory.sku'),
    t('inventory.product'),
    ...warehouses.map(warehouseName),
    t('inventory.stock.onHand'),
    t('inventory.stock.export.boxes'),
    t('inventory.stock.available'),
    ...(withCosts ? [t('inventory.stock.value')] : []),
  ];
  return {
    title: t('inventory.stock.export.title'),
    header,
    numeric: header.map((_, at) => at >= 2),
    rows: rows.map((row) => [
      row.product.sku,
      row.product.name,
      ...warehouses.map((id) => {
        const qty = onHandIn(row, id);
        return qty === null ? null : num(qty);
      }),
      num(row.onHand),
      boxesText(row.onHand, row.boxFactor, row.product.baseUnitName, t),
      num(row.available),
      ...(withCosts ? [row.value === undefined ? null : num(row.value)] : []),
    ]),
  };
}

/** The red banner of a drifting reconciliation (§5.3 D10). */
function DriftBanner() {
  const { t } = useTranslation();
  const run = useReconciliation(true);
  if (run.data?.status !== 'DRIFT') return null;
  return (
    <Alert variant="destructive" className="mb-4">
      <AlertDescription>
        {t('inventory.stock.drift', {
          count: run.data.diffCount,
          date: formatUbDateTime(Date.parse(run.data.startedAt)),
        })}
      </AlertDescription>
    </Alert>
  );
}

/** One product's stock by warehouse and by bin. */
export function StockProductPage() {
  const { t } = useTranslation();
  const id = Number.parseInt(useParams().id ?? '', 10);
  const canSeeCosts = useHasPermission('inventory.costs.manage');
  const stock = useProductStock(id);
  const warehouseName = useWarehouseName();
  const [similarOpen, setSimilarOpen] = useState(false);

  const loadProblem = problemFromError(stock.error);
  if (loadProblem) return <ProblemAlert problem={loadProblem} />;
  if (!stock.data) return <p className="text-sm text-muted-foreground">{t('common.loading')}</p>;
  const detail = stock.data;
  const unit = detail.product.baseUnitName;
  // A warehouse where the product has nothing, on hand or reserved, is left out (owner 2026-11-20).
  const held = detail.warehouses.filter(
    (row) => !new Decimal(row.onHand).isZero() || !new Decimal(row.reserved).isZero(),
  );

  return (
    <div className="space-y-4">
      <PageHeader
        title={detail.product.name}
        meta={<span className="font-mono">{detail.product.sku}</span>}
        actions={
          <>
            <StockReportMenu
              productIds={[detail.product.id]}
              label={`${detail.product.sku} - ${detail.product.name}`}
              trigger="button"
            />
            <Button variant="outline" onClick={() => setSimilarOpen(true)}>
              <Sparkles />
              {t('inventory.stock.similar.action')}
            </Button>
            <Button variant="outline" asChild>
              <Link to={`/inventory/movements?product=${detail.product.id}`}>
                <History />
                {t('inventory.movements.history')}
              </Link>
            </Button>
            <Button variant="outline" asChild>
              <Link to={`/catalog/products/${detail.product.id}`}>
                {t('inventory.stock.productCard')}
              </Link>
            </Button>
          </>
        }
      />
      {/*
        By warehouse beside by shelf from xl (owner 2026-10-30), once the shelves are back: beside
        their «Тун удахгүй» note the seven columns had half a row and scrolled sideways.
      */}
      <div className={cn('grid items-start gap-4', !BINS_SOON && 'xl:grid-cols-2')}>
        <Card>
          <CardHeader>
            <CardTitle>{t('inventory.stock.byWarehouse')}</CardTitle>
          </CardHeader>
          <CardContent>
            {held.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t('inventory.stock.noStock')}</p>
            ) : (
              <ListTable columns={canSeeCosts ? WAREHOUSE_COLUMNS : WAREHOUSE_COLUMNS_NO_COSTS}>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('inventory.warehouse')}</TableHead>
                    <TableHead className="text-right">{t('inventory.stock.onHand')}</TableHead>
                    <TableHead className="text-right">{t('inventory.stock.reserved')}</TableHead>
                    <TableHead className="text-right">{t('inventory.stock.available')}</TableHead>
                    {canSeeCosts ? (
                      <>
                        <TableHead className="text-right">{t('inventory.stock.avgCost')}</TableHead>
                        <TableHead className="text-right">{t('inventory.stock.value')}</TableHead>
                      </>
                    ) : null}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {held.map((row) => (
                    <TableRow key={row.warehouseId}>
                      <TruncateCell text={warehouseName(row.warehouseId)} />
                      <TableCell className="text-right font-mono">
                        {t('inventory.qtyWithUnit', { qty: formatQty(row.onHand), unit })}
                        <OffShelfNote row={row} />
                      </TableCell>
                      <TableCell className="text-right font-mono">
                        {formatQty(row.reserved)}
                      </TableCell>
                      <TableCell className="text-right font-mono">
                        {formatQty(row.available)}
                      </TableCell>
                      {canSeeCosts ? (
                        <>
                          <TableCell className="text-right font-mono">
                            {row.avgCost === undefined
                              ? t('common.none')
                              : formatTugrik(row.avgCost)}
                          </TableCell>
                          <TableCell className="text-right font-mono">
                            {row.value === undefined ? t('common.none') : formatTugrik(row.value)}
                          </TableCell>
                        </>
                      ) : null}
                    </TableRow>
                  ))}
                </TableBody>
              </ListTable>
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>{t('inventory.stock.byBin')}</CardTitle>
          </CardHeader>
          <CardContent>
            {BINS_SOON ? (
              <ComingSoonNote />
            ) : detail.bins.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t('inventory.stock.noStock')}</p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('inventory.warehouse')}</TableHead>
                    <TableHead>{t('inventory.bin')}</TableHead>
                    <TableHead>{t('inventory.bins.type')}</TableHead>
                    <TableHead className="text-right">{t('inventory.stock.onHand')}</TableHead>
                    <TableHead>
                      <span className="sr-only">{t('inventory.movements.history')}</span>
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {detail.bins.map((row) => (
                    <TableRow key={`${row.binId}:${row.lotId ?? ''}`}>
                      <TableCell>{warehouseName(row.warehouseId)}</TableCell>
                      <TableCell className="font-mono">{row.binCode}</TableCell>
                      <TableCell>{t(`inventory.binTypes.${row.binType}`)}</TableCell>
                      <TableCell className="text-right font-mono">
                        {t('inventory.qtyWithUnit', { qty: formatQty(row.onHand), unit })}
                      </TableCell>
                      <TableCell>
                        <Link
                          to={`/inventory/movements?product=${detail.product.id}&warehouse=${row.warehouseId}&bin=${row.binId}`}
                          className="text-sm text-link underline-offset-4 hover:underline"
                          aria-label={`${t('inventory.movements.history')}: ${row.binCode}`}
                        >
                          {t('inventory.movements.binHistory')}
                        </Link>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      </div>
      <SimilarProductsDialog
        productId={similarOpen ? detail.product.id : undefined}
        onClose={() => setSimilarOpen(false)}
      />
    </div>
  );
}
