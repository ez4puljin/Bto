import { BINS_SOON } from '@/lib/features';
import { cleanBarcode } from '@tugeel/shared/gtin';
import { History } from 'lucide-react';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import { useHasPermission } from '@/app/auth-context';
import { ColumnChooser } from '@/components/column-chooser';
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
import { DateRangeFilter } from '@/features/finance/date-range-filter';
import { NativeSelect } from '@/components/native-select';
import { PageHeader } from '@/components/page-header';
import { ProblemAlert } from '@/components/problem-alert';
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import type { ColumnSpec } from '@/lib/column-layout';
import { formatUbDateTime } from '@/lib/dayjs';
import { Input } from '@/components/ui/input';
import { withScanChar } from '@/lib/barcode-keys';
import { formatMnt, formatQty } from '@/lib/money';
import { problemFromError } from '@/lib/problem';
import { useWedgeScanner } from '@/lib/scan/use-wedge-scanner';
import { useHiddenColumns } from '@/lib/use-hidden-columns';
import { useMediaQuery, WIDE_SCREEN } from '@/lib/use-media-query';
import {
  type MovementDocType,
  type StockMovement,
  useBin,
  useBinLookup,
  useProductStock,
  useStockMovements,
} from './api';
import { useWarehouseName, useWarehouseOptions } from './helpers';
import { ProductSearch, WarehouseSelect } from './shared';

const KINDS = ['WHOLESALE', 'STORE', 'VEHICLE', 'TRANSIT'] as const;
const DOC_TYPES: readonly MovementDocType[] = ['GR', 'GI', 'BM', 'TR', 'ADJ', 'ST'];
const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** Documents that have a page of their own. */
const DOC_PAGES: Partial<Record<StockMovement['docType'], string>> = {
  GR: '/inventory/receipts',
  GI: '/inventory/issues',
  ADJ: '/inventory/adjustments',
  TR: '/inventory/transfers',
  ST: '/inventory/stocktakes',
};

const positiveId = (value: string | null) => {
  const id = Number.parseInt(value ?? '', 10);
  return Number.isSafeInteger(id) && id > 0 ? id : undefined;
};
const isDocType = (value: string | null): value is MovementDocType =>
  DOC_TYPES.some((type) => type === value);
const day = (value: string | null) => (value !== null && DAY.test(value) ? value : undefined);
/** A movement's quantity with its sign, thousands grouped («+1,200», «-3»). */
const signed = (qty: string) => (qty.startsWith('-') ? formatQty(qty) : `+${formatQty(qty)}`);

const COLUMNS = [
  'postedAt',
  'document',
  'movement',
  'warehouse',
  'bin',
  'product',
  'qty',
  'warehouseBalance',
  'binBalance',
  'unitCost',
  'value',
] as const;
type Column = (typeof COLUMNS)[number];
const LOCKED: readonly Column[] = ['postedAt', 'document', 'qty'];
const RIGHT: readonly Column[] = ['qty', 'warehouseBalance', 'binBalance', 'unitCost', 'value'];
/**
 * The costs of a cost holder start hidden below a wide screen (ADR-0066, ADR-0119), so the history
 * fits a laptop without a sideways scroll; from 1600px nothing is hidden. The column chooser
 * brings them back.
 */
const COSTS: readonly Column[] = ['unitCost', 'value'];
const NONE: readonly Column[] = [];

/**
 * How each column is sized (ADR-0119); the date and time, the document type and its number stack.
 * The default set is 55.25rem, what a till PC leaves (about 55.5). A tablet upright (about 40.5)
 * lets the movement's kind go first, which the document's type and the quantity's sign mostly say,
 * then the warehouse: 39.25rem. One product's history is 48.25rem, 39.25 without the kind
 * (ADR-0201).
 */
const COLUMN_SPECS: Record<Column, ColumnSpec> = {
  postedAt: { key: 'postedAt', kind: 'date' },
  document: { key: 'document', kind: 'text', weight: 1, min: 10 },
  movement: { key: 'movement', kind: 'text', weight: 1, min: 9, drop: 1 },
  warehouse: { key: 'warehouse', kind: 'text', weight: 1, drop: 2 },
  bin: { key: 'bin', kind: 'code' },
  product: { key: 'product', kind: 'text', weight: 3, min: 13 },
  qty: { key: 'qty', kind: 'qty', width: 9 },
  warehouseBalance: { key: 'warehouseBalance', kind: 'qty' },
  binBalance: { key: 'binBalance', kind: 'qty' },
  unitCost: { key: 'unitCost', kind: 'money' },
  value: { key: 'value', kind: 'money' },
};

/**
 * Movement history (SPEC §8.2 #1): every ledger row newest first, by product, warehouse, shelf,
 * document type and day, with a link to its document. Filtered by a product, each row also shows
 * the stock left in its warehouse and on its shelf; costs only for cost holders.
 */
export function MovementsPage() {
  const { t } = useTranslation();
  const canSeeCosts = useHasPermission('inventory.costs.manage');
  const [params, setParams] = useSearchParams();
  const productId = positiveId(params.get('product'));
  const warehouseId = positiveId(params.get('warehouse'));
  const binId = positiveId(params.get('bin'));
  const docParam = params.get('doc');
  const docType = isDocType(docParam) ? docParam : undefined;
  const from = day(params.get('from'));
  const to = day(params.get('to'));
  const movements = useStockMovements({ productId, warehouseId, binId, docType, from, to });
  const product = useProductStock(productId ?? 0, productId !== undefined);
  const bin = useBin(binId);
  const warehouses = useWarehouseOptions(KINDS);
  const warehouseName = useWarehouseName();
  const lookup = useBinLookup();
  const [missingBin, setMissingBin] = useState<string | null>(null);
  const rows = movements.data?.pages.flatMap((page) => page.data) ?? [];
  const withBalances = productId !== undefined;
  const columnChoice = useHiddenColumns('stockMovements', COLUMNS, LOCKED, COSTS, NONE);
  const wideScreen = useMediaQuery(WIDE_SCREEN);
  // The columns this page can show: balances with a product, costs for cost holders; one product's
  // history needs no product column, and nothing names a shelf while the shelves are on hold.
  const available = COLUMNS.filter((column) => {
    if (column === 'product') return !withBalances;
    if (column === 'bin') return !BINS_SOON;
    if (column === 'warehouseBalance') return withBalances;
    if (column === 'binBalance') return withBalances && !BINS_SOON;
    if (column === 'unitCost' || column === 'value') return canSeeCosts;
    return true;
  });
  const shown = (column: Column) => available.includes(column) && !columnChoice.hidden.has(column);
  // Only the default set lets columns go on a narrow window (ADR-0201): what a user chose in
  // «Баганууд» is shown as chosen and scrolls in its card when it is too wide.
  const defaults = wideScreen ? NONE : COSTS;
  const untouched =
    columnChoice.hidden.size === defaults.length &&
    defaults.every((column) => columnChoice.hidden.has(column));

  const update = (changes: Record<string, string | undefined>) =>
    setParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        for (const [key, value] of Object.entries(changes)) {
          if (value) next.set(key, value);
          else next.delete(key);
        }
        return next;
      },
      { replace: true },
    );

  const findBin = (code: string) => {
    if (warehouseId === undefined) return;
    lookup.mutate(
      { warehouseId, code },
      {
        onSuccess: (found) => {
          setMissingBin(null);
          update({ bin: String(found.id) });
        },
        onError: () => setMissingBin(code),
      },
    );
  };

  const visible = available.filter(shown);
  const columnSpec = visible.map((column) =>
    untouched ? COLUMN_SPECS[column] : { ...COLUMN_SPECS[column], drop: undefined },
  );
  const columns = visible.length;

  return (
    <div>
      <PageHeader
        title={t('inventory.movements.title')}
        description={t('inventory.movements.intro')}
      />
      {/* Every filter in one bar (ADR-0066): the product is a search pill until chosen, then a chip. */}
      <FilterBar
        end={
          <ColumnChooser
            keys={available}
            locked={LOCKED}
            label={(column) => t(`inventory.movements.columns.${column}`)}
            hidden={columnChoice.hidden}
            toggle={columnChoice.toggle}
            showAll={columnChoice.showAll}
          />
        }
      >
        {productId !== undefined ? (
          <FilterChip
            clearLabel={t('inventory.movements.clearProduct')}
            onClear={() => update({ product: undefined })}
          >
            <span className="font-mono text-muted-foreground">{product.data?.product.sku}</span>{' '}
            <span>{product.data?.product.name}</span>
          </FilterChip>
        ) : (
          <>
            <label htmlFor="movements-product" className="sr-only">
              {t('inventory.movements.product')}
            </label>
            <ProductSearch
              id="movements-product"
              variant="filter"
              className="sm:w-64"
              pickLabel={t('inventory.movements.pick')}
              onPick={(picked) => update({ product: String(picked.id) })}
            />
          </>
        )}
        <WarehouseSelect
          variant="filter"
          options={warehouses.options}
          value={warehouseId}
          emptyLabel={t('inventory.allWarehouses')}
          onChange={(id) =>
            update({ warehouse: id === undefined ? undefined : String(id), bin: undefined })
          }
        />
        <NativeSelect
          variant="filter"
          aria-label={t('inventory.movements.docType')}
          value={docType ?? ''}
          onChange={(event) => update({ doc: event.target.value || undefined })}
        >
          <option value="">{t('inventory.movements.allDocTypes')}</option>
          {DOC_TYPES.map((type) => (
            <option key={type} value={type}>
              {t(`inventory.movements.docTypes.${type}`)}
            </option>
          ))}
        </NativeSelect>
        <DateRangeFilter
          label={t('inventory.date')}
          fromLabel={t('inventory.movements.from')}
          toLabel={t('inventory.movements.to')}
          from={from}
          to={to}
          onFrom={(value) => update({ from: value })}
          onTo={(value) => update({ to: value })}
          onRange={(from, to) => update({ from, to })}
        />
        {BINS_SOON ? null : binId !== undefined ? (
          <FilterChip
            clearLabel={t('inventory.movements.clearBin')}
            onClear={() => update({ bin: undefined })}
          >
            <span className="text-muted-foreground">{t('inventory.movements.bin')}</span>{' '}
            <span className="font-mono">{bin.data?.code}</span>
          </FilterChip>
        ) : warehouseId !== undefined ? (
          <ShelfFilter onFind={findBin} />
        ) : null}
      </FilterBar>
      {missingBin && binId === undefined ? (
        <p className="mb-3 text-sm text-destructive">
          {t('inventory.movements.binNotFound', { code: missingBin })}
        </p>
      ) : null}
      <ProblemAlert problem={problemFromError(movements.error)} onRetry={movements.refetch} />
      <ListCard scroll>
        <ListTable columns={columnSpec}>
          <TableHeader>
            <TableRow>
              {visible.map((column) => (
                <TableHead
                  key={column}
                  className={RIGHT.includes(column) ? 'text-right' : undefined}
                >
                  {t(`inventory.movements.columns.${column}`)}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {movements.isPending ? <SkeletonRows columns={columns} /> : null}
            {rows.map((row) => {
              const docPage = DOC_PAGES[row.docType];
              const number = row.docNumber ?? t('common.none');
              const [date, time] = formatUbDateTime(Date.parse(row.postedAt)).split(' ');
              return (
                <TableRow key={row.id}>
                  <TableCell className="font-mono">
                    <div className="flex flex-col">
                      <span>{date}</span>
                      <span className="text-xs text-muted-foreground">{time}</span>
                    </div>
                  </TableCell>
                  <TableCell>
                    <div className="flex flex-col">
                      <span className="text-muted-foreground">
                        {t(`inventory.movements.docTypes.${row.docType}`)}
                      </span>
                      {docPage ? (
                        <Link
                          to={`${docPage}/${row.docId}`}
                          className="font-mono text-link underline-offset-4 hover:underline"
                        >
                          {number}
                        </Link>
                      ) : (
                        <span className="font-mono">{number}</span>
                      )}
                    </div>
                  </TableCell>
                  {shown('movement') ? (
                    <TableCell>{t(`inventory.movements.types.${row.movementType}`)}</TableCell>
                  ) : null}
                  {shown('warehouse') ? (
                    <TableCell>{warehouseName(row.warehouseId)}</TableCell>
                  ) : null}
                  {shown('bin') ? <TableCell className="font-mono">{row.binCode}</TableCell> : null}
                  {shown('product') ? (
                    <TruncateCell text={`${row.product.sku} ${row.product.name}`}>
                      <Link
                        to={`/inventory/stock/${row.product.id}`}
                        className="text-link underline-offset-4 hover:underline"
                      >
                        <span className="font-mono text-muted-foreground">{row.product.sku}</span>{' '}
                        {row.product.name}
                      </Link>
                    </TruncateCell>
                  ) : null}
                  <TableCell className="text-right font-mono">
                    <div className="flex flex-col items-end">
                      <span
                        className={row.qtyBase.startsWith('-') ? 'text-destructive' : undefined}
                      >
                        {t('inventory.qtyWithUnit', {
                          qty: signed(row.qtyBase),
                          unit: row.product.baseUnitName,
                        })}
                      </span>
                      {row.freeGoods ? (
                        <span className="font-sans text-xs font-medium text-primary print:text-foreground">
                          {t('reports.books.columns.freeInQty')}
                        </span>
                      ) : null}
                      {row.unitName !== row.product.baseUnitName ? (
                        <span className="text-xs text-muted-foreground">
                          {t('inventory.movements.entered', {
                            qty: formatQty(row.enteredQty),
                            unit: row.unitName,
                          })}
                        </span>
                      ) : null}
                    </div>
                  </TableCell>
                  {shown('warehouseBalance') ? (
                    <TableCell className="text-right font-mono">
                      {row.warehouseBalance ? formatQty(row.warehouseBalance) : t('common.none')}
                    </TableCell>
                  ) : null}
                  {shown('binBalance') ? (
                    <TableCell className="text-right font-mono">
                      {row.binBalance ? formatQty(row.binBalance) : t('common.none')}
                    </TableCell>
                  ) : null}
                  {shown('unitCost') ? (
                    <TableCell className="text-right font-mono">
                      {row.unitCost === undefined ? t('common.none') : formatMnt(row.unitCost)}
                    </TableCell>
                  ) : null}
                  {shown('value') ? (
                    <TableCell className="text-right font-mono">
                      {row.value === undefined ? t('common.none') : formatMnt(row.value)}
                    </TableCell>
                  ) : null}
                </TableRow>
              );
            })}
          </TableBody>
        </ListTable>
        {!movements.isPending && rows.length === 0 ? (
          <EmptyState icon={History} title={t('inventory.movements.empty')} />
        ) : null}
        <LoadMore query={movements} />
      </ListCard>
    </div>
  );
}

/**
 * The bar's shelf filter (ADR-0066): a pill taking a typed or scanned label, read by physical key
 * so the keyboard layout does not matter; a scanner works without clicking it first.
 */
function ShelfFilter({ onFind }: { onFind: (code: string) => void }) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState('');
  const root = useRef<HTMLDivElement>(null);
  const submit = (text: string) => {
    const code = cleanBarcode(text);
    setDraft('');
    if (code) onFind(code);
  };
  useWedgeScanner(submit, true, { letters: true, root });
  return (
    <div ref={root} className="w-full sm:w-64">
      <Input
        aria-label={t('inventory.movements.bin')}
        placeholder={t('inventory.movements.binPlaceholder')}
        autoComplete="off"
        spellCheck={false}
        className="h-8 rounded-full font-mono md:text-[0.8125rem]"
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            submit(draft);
            return;
          }
          const typed = withScanChar(event, draft);
          if (typed !== null) setDraft(typed);
        }}
      />
    </div>
  );
}
