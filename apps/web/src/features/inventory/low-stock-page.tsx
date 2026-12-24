import { PackageMinus } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { useHasPermission } from '@/app/auth-context';
import { ConfirmDialog } from '@/components/confirm-dialog';
import {
  EmptyState,
  FilterBar,
  FilterChip,
  ListCard,
  ListTable,
  LoadMore,
  SkeletonRows,
  TruncateCell,
} from '@/components/list';
import { NativeSelect } from '@/components/native-select';
import { PageHeader } from '@/components/page-header';
import { ProblemAlert } from '@/components/problem-alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { ProductFilterDialog } from '@/features/catalog/product-filter-dialog';
import { filterParam, readFilters } from '@/features/catalog/product-filters';
import { useProductSuppliersOf } from '@/features/partners/api';
import type { ColumnSpec } from '@/lib/column-layout';
import { formatQty } from '@/lib/money';
import { problemFromError } from '@/lib/problem';
import { useSetParam } from '@/lib/search-params';
import { useAction } from '@/lib/use-action';
import { randomUuid } from '@/lib/uuid';
import { type LowStockRow, useLowStock, useTransferMutations } from './api';
import { useCanWrite, useWarehouseName, useWarehouseOptions } from './helpers';
import { WarehouseSelect } from './shared';

const SHELF_KINDS = ['WHOLESALE', 'STORE'] as const;
const WHOLESALE = ['WHOLESALE'] as const;

const positiveId = (value: string | null) => {
  const id = Number.parseInt(value ?? '', 10);
  return Number.isSafeInteger(id) && id > 0 ? id : undefined;
};

/** The warehouse most of the rows call home: where a store asks for them (never a hall). */
function commonHome(
  rows: readonly LowStockRow[],
  sources: readonly { id: number }[],
): number | undefined {
  const counts = new Map<number, number>();
  for (const row of rows) {
    if (
      row.homeWarehouseId !== null &&
      sources.some((source) => source.id === row.homeWarehouseId)
    ) {
      counts.set(row.homeWarehouseId, (counts.get(row.homeWarehouseId) ?? 0) + 1);
    }
  }
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
}

/**
 * The low-stock list (SPEC §8.2 #4, ADR-0039): what a warehouse has run out of or holds at or
 * below its minimum, with the quantity up to the maximum. At the supermarket the clerk picks rows
 * and asks a wholesale warehouse for them in one transfer request; a wholesale list shows the main
 * supplier.
 */
export function LowStockPage() {
  const { t } = useTranslation();
  const [params] = useSearchParams();
  const setParam = useSetParam();
  const warehouses = useWarehouseOptions(SHELF_KINDS);
  const warehouseName = useWarehouseName();
  const canRequest = useHasPermission('inventory.transfers.manage');
  const canWrite = useCanWrite();
  const warehouseId = positiveId(params.get('warehouseId'));
  const allWarehouses = warehouseId === undefined;
  const warehouse = warehouses.options.find((option) => option.id === warehouseId);
  const rawStatus = params.get('status');
  const status = rawStatus === 'OUT' || rawStatus === 'LOW' ? rawStatus : undefined;
  const supplierFilters = { supplier: readFilters(params).supplier };
  const supplier = filterParam('supplier', supplierFilters) ?? undefined;
  const [supplierOpen, setSupplierOpen] = useState(false);
  const warehouseIds = warehouses.options
    .filter((option) => allWarehouses || option.id === warehouseId)
    .map((option) => option.id);
  const low = useLowStock(warehouseIds, { status, supplier });
  const pending = warehouses.isPending || (warehouseIds.length > 0 && low.isPending);
  const rows = low.data?.pages.flatMap((page) => page.data) ?? [];
  const isStore = warehouse?.kind === 'STORE';
  const suppliers = useProductSuppliersOf(
    rows.map((row) => row.product.id),
    warehouse?.kind === 'WHOLESALE',
  );
  const supplierOf = (productId: number) => {
    const links = (suppliers.data ?? []).filter((link) => link.productId === productId);
    return (links.find((link) => link.isMain) ?? links[0])?.supplier.name;
  };
  const requestable = isStore && canRequest && warehouseId !== undefined && canWrite(warehouseId);
  // Reset synchronously for every filter transition, including history navigation. Keeping the
  // filter key with the selection also prevents old selections returning from the query cache.
  const selectionKey = JSON.stringify([warehouseId, status, supplier]);
  const [selection, setSelection] = useState<{ key: string; ids: ReadonlySet<number> }>({
    key: selectionKey,
    ids: new Set(),
  });
  if (selection.key !== selectionKey) setSelection({ key: selectionKey, ids: new Set() });
  const selected = selection.key === selectionKey ? selection.ids : new Set<number>();
  const setSelected = (next: ReadonlySet<number>) => setSelection({ key: selectionKey, ids: next });
  const chosen = rows.filter((row) => selected.has(row.product.id));
  const allChosen = rows.length > 0 && chosen.length === rows.length;

  const pickWarehouse = (id: number | undefined) => {
    setSelected(new Set());
    setParam('warehouseId', id === undefined ? null : String(id));
  };
  const toggle = (productId: number, on: boolean) =>
    setSelection((previous) => {
      const next = new Set(previous.key === selectionKey ? previous.ids : []);
      if (on) next.add(productId);
      else next.delete(productId);
      return { key: selectionKey, ids: next };
    });

  const wholesale = warehouse?.kind === 'WHOLESALE';
  // The columns this list shows (ADR-0119): the ticks for a requester, the home warehouse at a
  // store, the main supplier at a wholesale warehouse. A store's list with its ticks is 54.25rem
  // (a wholesale one 51.5), whole on a till PC (about 55.5). A tablet upright (about 40.5) lets the
  // two limits go, which «Нөхөх тоо» already answers (44.25, 41.5), then where the goods come
  // from (37, 34.5): the product's page says it (ADR-0201).
  const columnSpec: ColumnSpec[] = [
    ...(requestable ? [{ key: 'select', kind: 'check' } as const] : []),
    ...(allWarehouses ? [{ key: 'warehouse', kind: 'text', weight: 1, min: 7.25 } as const] : []),
    { key: 'product', kind: 'text', weight: 3, min: 12 },
    { key: 'status', kind: 'status' },
    { key: 'onHand', kind: 'qty', width: 8.5 },
    { key: 'min', kind: 'qty', width: 5, drop: 1 },
    { key: 'max', kind: 'qty', width: 5, drop: 1 },
    { key: 'suggested', kind: 'qty', width: 5.5 },
    ...(isStore ? [{ key: 'home', kind: 'text', weight: 1, min: 7.25, drop: 2 } as const] : []),
    ...(wholesale ? [{ key: 'supplier', kind: 'text', weight: 2, drop: 2 } as const] : []),
  ];
  const columns = columnSpec.length;

  return (
    <div>
      <PageHeader
        title={t('inventory.lowStock.title')}
        description={t('inventory.lowStock.intro')}
        actions={
          // The bulk action is the page's main button, counting the ticked rows (docs/ui.md).
          requestable && warehouseId !== undefined ? (
            <RequestTransfer
              key={selectionKey}
              storeId={warehouseId}
              rows={chosen}
              onCreated={() => setSelected(new Set())}
            />
          ) : null
        }
      />
      <FilterBar>
        <WarehouseSelect
          variant="filter"
          options={warehouses.options}
          value={warehouseId}
          emptyLabel={t('inventory.pickWarehouse')}
          onChange={pickWarehouse}
        />
        <NativeSelect
          variant="filter"
          aria-label={t('inventory.lowStock.columns.status')}
          value={status ?? ''}
          onChange={(event) => setParam('status', event.target.value)}
        >
          <option value="">{t('inventory.lowStock.allStatuses')}</option>
          <option value="OUT">{t('inventory.lowStock.statuses.OUT')}</option>
          <option value="LOW">{t('inventory.lowStock.statuses.LOW')}</option>
        </NativeSelect>
        {supplier ? (
          <FilterChip
            clearLabel={t('catalog.products.filters.clear', {
              name: t('catalog.products.filters.fields.supplier'),
            })}
            onClear={() => setParam('supplier', null)}
          >
            <button type="button" className="cursor-pointer" onClick={() => setSupplierOpen(true)}>
              {t('catalog.products.filters.fields.supplier')} (
              {supplierFilters.supplier?.ids.length})
            </button>
          </FilterChip>
        ) : (
          <Button variant="outline" size="sm" onClick={() => setSupplierOpen(true)}>
            {t('catalog.products.filters.fields.supplier')}
          </Button>
        )}
      </FilterBar>
      {supplierOpen ? (
        <ProductFilterDialog
          field="supplier"
          filters={supplierFilters}
          apply={(next) => {
            setParam('supplier', filterParam('supplier', next));
            setSupplierOpen(false);
          }}
          close={() => setSupplierOpen(false)}
        />
      ) : null}
      <>
        <ProblemAlert
          problem={problemFromError(warehouses.error ?? low.error)}
          onRetry={warehouses.error ? undefined : low.refetch}
        />
        <ListCard scroll>
          <ListTable columns={columnSpec}>
            <TableHeader>
              <TableRow>
                {requestable ? (
                  <TableHead>
                    <Checkbox
                      aria-label={t('inventory.lowStock.selectAll')}
                      checked={allChosen}
                      onCheckedChange={(on) =>
                        setSelected(
                          on === true ? new Set(rows.map((row) => row.product.id)) : new Set(),
                        )
                      }
                    />
                  </TableHead>
                ) : null}
                {allWarehouses ? <TableHead>{t('inventory.warehouse')}</TableHead> : null}
                <TableHead>{t('inventory.lowStock.columns.product')}</TableHead>
                <TableHead>{t('inventory.lowStock.columns.status')}</TableHead>
                <TableHead className="text-right">
                  {t('inventory.lowStock.columns.onHand')}
                </TableHead>
                <TableHead className="text-right">{t('inventory.lowStock.columns.min')}</TableHead>
                <TableHead className="text-right">{t('inventory.lowStock.columns.max')}</TableHead>
                <TableHead className="text-right">
                  {t('inventory.lowStock.columns.suggested')}
                </TableHead>
                {isStore ? <TableHead>{t('inventory.lowStock.columns.home')}</TableHead> : null}
                {wholesale ? (
                  <TableHead>{t('inventory.lowStock.columns.supplier')}</TableHead>
                ) : null}
              </TableRow>
            </TableHeader>
            <TableBody>
              {pending ? <SkeletonRows columns={columns} /> : null}
              {rows.map((row) => (
                <TableRow
                  key={`${row.warehouseId}:${row.product.id}`}
                  data-state={selected.has(row.product.id) ? 'selected' : undefined}
                >
                  {requestable ? (
                    <TableCell>
                      <Checkbox
                        aria-label={t('inventory.lowStock.select', { name: row.product.name })}
                        checked={selected.has(row.product.id)}
                        onCheckedChange={(on) => toggle(row.product.id, on === true)}
                      />
                    </TableCell>
                  ) : null}
                  {allWarehouses ? <TableCell>{warehouseName(row.warehouseId)}</TableCell> : null}
                  <TruncateCell text={`${row.product.sku} ${row.product.name}`}>
                    <Link
                      to={`/inventory/stock/${row.product.id}`}
                      className="text-link underline-offset-4 hover:underline"
                    >
                      <span className="font-mono text-muted-foreground">{row.product.sku}</span>{' '}
                      {row.product.name}
                    </Link>
                  </TruncateCell>
                  <TableCell>
                    <Badge variant={row.status === 'OUT' ? 'destructive' : 'warning'}>
                      {t(`inventory.lowStock.statuses.${row.status}`)}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-right font-mono">
                    {t('inventory.qtyWithUnit', {
                      qty: formatQty(row.onHand),
                      unit: row.product.baseUnitName,
                    })}
                  </TableCell>
                  <TableCell className="text-right font-mono">
                    {row.minQty ? formatQty(row.minQty) : t('common.none')}
                  </TableCell>
                  <TableCell className="text-right font-mono">
                    {row.maxQty ? formatQty(row.maxQty) : t('common.none')}
                  </TableCell>
                  <TableCell className="text-right font-mono font-medium">
                    {row.suggestedQty ? formatQty(row.suggestedQty) : t('common.none')}
                  </TableCell>
                  {isStore ? (
                    <TableCell>
                      {row.homeWarehouseId === null
                        ? t('common.none')
                        : warehouseName(row.homeWarehouseId)}
                    </TableCell>
                  ) : null}
                  {wholesale ? (
                    <TableCell>{supplierOf(row.product.id) ?? t('common.none')}</TableCell>
                  ) : null}
                </TableRow>
              ))}
            </TableBody>
          </ListTable>
          {!pending && !warehouses.error && !low.error && rows.length === 0 ? (
            <EmptyState icon={PackageMinus} title={t('inventory.lowStock.empty')} />
          ) : null}
          <LoadMore query={low} />
        </ListCard>
      </>
    </div>
  );
}

/**
 * The store asks a wholesale warehouse for the chosen rows: one request draft, each row in its
 * base unit at the suggested quantity (1 without one), edited on the transfer page before sending.
 */
function RequestTransfer(props: {
  storeId: number;
  rows: readonly LowStockRow[];
  onCreated: () => void;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const sources = useWarehouseOptions(WHOLESALE);
  const mutations = useTransferMutations();
  const action = useAction();
  const [open, setOpen] = useState(false);
  const [key, setKey] = useState(randomUuid);
  const [source, setSource] = useState<number | undefined>();

  const ask = () => {
    action.clear();
    setKey(randomUuid());
    setSource(commonHome(props.rows, sources.options) ?? sources.options[0]?.id);
    setOpen(true);
  };
  const create = () =>
    void action.run(async () => {
      if (source === undefined) return;
      const transfer = await mutations.create.mutateAsync({
        key,
        origin: 'REQUEST',
        sourceWarehouseId: source,
        destWarehouseId: props.storeId,
        lines: props.rows.map((row) => ({
          productUnitId: row.baseUnitId,
          qty: row.suggestedQty ?? '1',
        })),
      });
      setOpen(false);
      props.onCreated();
      await navigate(`/inventory/transfers/${transfer.id}`);
    });

  return (
    <>
      <Button disabled={props.rows.length === 0} onClick={ask}>
        {t('inventory.lowStock.request', { count: props.rows.length })}
      </Button>
      <ConfirmDialog
        open={open}
        variant="default"
        title={t('inventory.lowStock.requestTitle')}
        description={t('inventory.lowStock.requestDescription', { count: props.rows.length })}
        confirmLabel={t('inventory.lowStock.createRequest')}
        pending={mutations.create.isPending}
        disabled={source === undefined}
        problem={action.problem}
        onConfirm={create}
        onClose={() => setOpen(false)}
      >
        <WarehouseSelect
          label={t('inventory.lowStock.source')}
          options={sources.options}
          value={source}
          emptyLabel={t('inventory.pickWarehouse')}
          onChange={setSource}
        />
      </ConfirmDialog>
    </>
  );
}
