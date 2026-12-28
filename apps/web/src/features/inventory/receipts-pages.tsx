import { businessDate } from '@tugeel/shared/time';
import { FileText, PackagePlus, Plus, ScanText } from 'lucide-react';
import { type ReactNode, useDeferredValue, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, Navigate, useLocation, useParams, useSearchParams } from 'react-router';
import { useHasPermission } from '@/app/auth-context';
import { RequirePermission } from '@/app/require-auth';
import {
  ChevronHead,
  EmptyState,
  FilterBar,
  FilterChip,
  LinkRow,
  ListCard,
  ListTable,
  LoadMore,
  SearchField,
  SkeletonRows,
  TruncateCell,
} from '@/components/list';
import { NativeSelect } from '@/components/native-select';
import { WeightCell } from '@/components/weight-cell';
import { PageHeader } from '@/components/page-header';
import { ProblemAlert } from '@/components/problem-alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { DateRangeFilter } from '@/features/finance/date-range-filter';
import { useSupplier } from '@/features/partners/api';
import { SupplierPicker } from '@/features/partners/supplier-picker';
import type { ColumnSpec } from '@/lib/column-layout';
import { formatTugrik } from '@/lib/money';
import { problemFromError } from '@/lib/problem';
import { useSetParam } from '@/lib/search-params';
import { cn } from '@/lib/utils';
import {
  type ReceiptDetail,
  type ReceiptStatus,
  useProductStock,
  useReceipt,
  useReceipts,
} from './api';
import { useWarehouseOptions, wantsScanFocus } from './helpers';
import { ReceiptForm } from './receipt-form';
import { useReceiptNoteReading } from './receipt-notes-api';
import { receiptNextStep, unnumberedTitle } from './next-step';
import { DocStatusBadge, NextStep, ProductSearch, WarehouseSelect } from './shared';

const RECEIPT_STATUSES: readonly ReceiptStatus[] = ['DRAFT', 'POSTED', 'CANCELLED'];
const RECEIVING_KINDS = ['WHOLESALE', 'STORE'] as const;

/** The status filter's last choice: posted receipts whose cost waits for the accountant. */
const COSTING_PENDING = 'COSTING_PENDING';
/** … and the one whose goods have not all arrived (ADR-0421). */
const AWAITED = 'AWAITED';

const isStatus = (value: string | null): value is ReceiptStatus =>
  RECEIPT_STATUSES.some((status) => status === value);

/** The receipts list's columns (ADR-0119); the amount only for cost holders. */
const COLUMNS: readonly ColumnSpec[] = [
  { key: 'number', kind: 'number' },
  { key: 'date', kind: 'date' },
  { key: 'supplier', kind: 'text', weight: 3, min: 8 },
  // «Гүйлгээний утга» in place of «Падаан» (owner 2026-12-16).
  { key: 'note', kind: 'text', weight: 3, min: 8 },
  { key: 'payment', kind: 'text', weight: 1, drop: 1 },
  { key: 'amount', kind: 'money' },
  { key: 'lines', kind: 'count', drop: 2 },
  // «Нийт жин (кг)» (owner 2026-12-14): «2,359.6» and the «N жингүй» under it.
  { key: 'weight', kind: 'qty', width: 8 },
  // Two pills: the document's status and, for a cost holder, the costing's.
  { key: 'status', kind: 'status', width: 15.5 },
  // Who made it (owner 2026-12-28); the payment and the line count leave a narrow window first.
  { key: 'createdBy', kind: 'text', weight: 1, min: 7, drop: 3 },
  { key: 'chevron', kind: 'chevron' },
];
const COLUMNS_NO_COSTS = COLUMNS.filter((column) => column.key !== 'amount');

/**
 * Goods receipts (ADR-0033, ADR-0099): every user reads them, filtered by the delivery note's dates,
 * the supplier, a product they hold or a warehouse they fill; cost holders see each note's payable;
 * accountants find the ones waiting for costs.
 */
export function ReceiptsPage() {
  const { t } = useTranslation();
  const canManage = useHasPermission('inventory.receipts.manage');
  const canCost = useHasPermission('inventory.costs.manage');
  const [params] = useSearchParams();
  const setParam = useSetParam();
  const [search, setSearch] = useState(params.get('q') ?? '');
  const q = useDeferredValue(search.trim());
  const statusParam = params.get('status');
  const status = isStatus(statusParam) ? statusParam : undefined;
  const idParam = (name: string) => {
    const value = Number.parseInt(params.get(name) ?? '', 10);
    return Number.isNaN(value) ? undefined : value;
  };
  const warehouseId = idParam('warehouseId');
  const supplierId = idParam('supplierId');
  const productId = idParam('productId');
  const from = params.get('from') ?? undefined;
  const to = params.get('to') ?? undefined;
  const costingPending = params.get('costing') === 'pending';
  const awaited = params.get('awaited') === '1';
  const warehouses = useWarehouseOptions(RECEIVING_KINDS);
  const supplier = useSupplier(supplierId ?? 0, supplierId !== undefined);
  const product = useProductStock(productId ?? 0, productId !== undefined);
  const receipts = useReceipts({
    q,
    status,
    warehouseId,
    costingPending,
    awaited,
    supplierId,
    productId,
    from,
    to,
  });
  const rows = receipts.data?.pages.flatMap((page) => page.data) ?? [];

  // Old links (the home page, the search) opened a create dialog; a receipt is now its own page.
  if (params.get('new') === '1') return <Navigate to="/inventory/receipts/new" replace />;

  return (
    <div>
      <PageHeader
        title={t('inventory.receipts.title')}
        actions={
          canManage ? (
            <>
              <Button asChild variant="outline">
                <Link to="/inventory/receipts/notes">
                  <ScanText />
                  {t('inventory.noteReading.title')}
                </Link>
              </Button>
              <Button asChild>
                <Link to="/inventory/receipts/new">
                  <Plus />
                  {t('inventory.receipts.create')}
                </Link>
              </Button>
            </>
          ) : null
        }
      />
      <FilterBar>
        <SearchField
          aria-label={t('common.search')}
          placeholder={t('inventory.receipts.searchWithNote')}
          value={search}
          onChange={(event) => {
            setSearch(event.target.value);
            setParam('q', event.target.value.trim());
          }}
        />
        <DateRangeFilter
          label={t('inventory.date')}
          fromLabel={t('inventory.receipts.from')}
          toLabel={t('inventory.receipts.to')}
          from={from}
          to={to}
          onFrom={(value) => setParam('from', value ?? '')}
          onTo={(value) => setParam('to', value ?? '')}
        />
        {supplierId !== undefined ? (
          <FilterChip
            clearLabel={t('inventory.receipts.clearSupplier')}
            onClear={() => setParam('supplierId', '')}
          >
            {supplier.data?.name ?? t('common.loading')}
          </FilterChip>
        ) : (
          <div className="w-full sm:w-48">
            <label htmlFor="receipts-supplier" className="sr-only">
              {t('inventory.receipts.supplier')}
            </label>
            <SupplierPicker
              floating
              variant="filter"
              id="receipts-supplier"
              value={null}
              onChange={(picked) => setParam('supplierId', picked ? String(picked.id) : '')}
            />
          </div>
        )}
        {productId !== undefined ? (
          <FilterChip
            clearLabel={t('inventory.receipts.clearProduct')}
            onClear={() => setParam('productId', '')}
          >
            <span className="font-mono text-muted-foreground">{product.data?.product.sku}</span>{' '}
            <span>{product.data?.product.name}</span>
          </FilterChip>
        ) : (
          <>
            <label htmlFor="receipts-product" className="sr-only">
              {t('inventory.receipts.product')}
            </label>
            <ProductSearch
              id="receipts-product"
              variant="filter"
              className="sm:w-48"
              pickLabel={t('inventory.receipts.pickProduct')}
              onPick={(picked) => setParam('productId', String(picked.id))}
            />
          </>
        )}
        <WarehouseSelect
          variant="filter"
          options={warehouses.options}
          value={warehouseId}
          emptyLabel={t('inventory.allWarehouses')}
          onChange={(id) => setParam('warehouseId', id === undefined ? '' : String(id))}
        />
        <NativeSelect
          variant="filter"
          aria-label={t('inventory.status')}
          value={costingPending ? COSTING_PENDING : awaited ? AWAITED : (status ?? '')}
          onChange={(event) => {
            const { value } = event.target;
            setParam('costing', value === COSTING_PENDING ? 'pending' : '');
            setParam('awaited', value === AWAITED ? '1' : '');
            setParam('status', isStatus(value) ? value : '');
          }}
        >
          <option value="">{t('inventory.adjustments.allStatuses')}</option>
          {RECEIPT_STATUSES.map((value) => (
            <option key={value} value={value}>
              {t(`inventory.docStatus.${value}`)}
            </option>
          ))}
          {/* In the row's own words, among the statuses, where it is looked for (owner 2026-12-28). */}
          {canCost || costingPending ? (
            <option value={COSTING_PENDING}>{t('inventory.receipts.costingPending')}</option>
          ) : null}
          <option value={AWAITED}>{t('inventory.receipts.awaited')}</option>
        </NativeSelect>
      </FilterBar>
      <ProblemAlert problem={problemFromError(receipts.error)} onRetry={receipts.refetch} />
      <ListCard scroll>
        <ListTable columns={canCost ? COLUMNS : COLUMNS_NO_COSTS}>
          <TableHeader>
            <TableRow>
              <TableHead>{t('inventory.number')}</TableHead>
              <TableHead>{t('inventory.date')}</TableHead>
              <TableHead>{t('inventory.receipts.supplier')}</TableHead>
              <TableHead>{t('inventory.receipts.noteColumn')}</TableHead>
              <TableHead>{t('inventory.receipts.payment')}</TableHead>
              {canCost ? (
                <TableHead className="text-right">{t('inventory.receipts.amount')}</TableHead>
              ) : null}
              <TableHead className="text-right">{t('inventory.lines')}</TableHead>
              <TableHead className="text-right">{t('inventory.receipts.weightKg')}</TableHead>
              <TableHead>{t('inventory.status')}</TableHead>
              <TableHead>{t('inventory.receipts.createdBy')}</TableHead>
              <ChevronHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {receipts.isPending ? <SkeletonRows columns={canCost ? 11 : 10} /> : null}
            {rows.map((receipt) => (
              <LinkRow key={receipt.id} to={`/inventory/receipts/${receipt.id}`}>
                <TableCell className="font-mono">
                  <Link
                    to={`/inventory/receipts/${receipt.id}`}
                    className="font-medium underline-offset-4 hover:underline"
                  >
                    {receipt.number ?? unnumberedTitle(t, receipt.status, receipt.id)}
                  </Link>
                </TableCell>
                <TableCell className="font-mono">
                  {receipt.supplierDocDate ?? receipt.effectiveDate ?? t('common.none')}
                  {receipt.expectedOn &&
                  (receipt.awaitedLines > 0 || receipt.status === 'DRAFT') ? (
                    <span
                      className={cn(
                        'block text-xs',
                        receipt.expectedOn < businessDate() ? 'text-destructive' : 'text-warning',
                      )}
                    >
                      {t('inventory.receipt.arrival.on', { date: receipt.expectedOn.slice(5) })}
                    </span>
                  ) : null}
                </TableCell>
                <TruncateCell text={receipt.supplierName} />
                <TruncateCell text={receipt.note ?? t('common.none')} />
                <TableCell>
                  {t(`inventory.receipt.paymentMethods.${receipt.paymentMethod}`)}
                </TableCell>
                {canCost ? (
                  <TableCell className="text-right font-mono">
                    {receipt.netAmount ? formatTugrik(receipt.netAmount) : t('common.none')}
                  </TableCell>
                ) : null}
                <TableCell className="text-right font-mono">{receipt.lineCount}</TableCell>
                <WeightCell
                  kg={receipt.weightKg}
                  missing={receipt.weightMissing}
                  unweighted={t('inventory.receipts.unweighted', { count: receipt.weightMissing })}
                />
                <TableCell>
                  <div className="flex gap-1">
                    <DocStatusBadge status={receipt.status} />
                    {receipt.costingStatus ? (
                      <Badge variant={receipt.costingStatus === 'PENDING' ? 'warning' : 'outline'}>
                        {t(`inventory.costingStatus.${receipt.costingStatus}`)}
                      </Badge>
                    ) : null}
                  </div>
                </TableCell>
                <TruncateCell text={receipt.createdByName ?? t('common.none')} />
              </LinkRow>
            ))}
          </TableBody>
        </ListTable>
        {!receipts.isPending && rows.length === 0 ? (
          <EmptyState icon={PackagePlus} title={t('inventory.receipts.empty')} />
        ) : null}
        <LoadMore query={receipts} />
      </ListCard>
    </div>
  );
}

/**
 * One receipt on its own page (`/inventory/receipts/:id`, `new` for a receipt not made yet): the
 * delivery note's header on top, the lines below (ReceiptForm). A new receipt takes its draft's
 * address once its first line is added and the page stays mounted (same route, same key), so the
 * scan box keeps the cursor, the active shelf and what the last scan did.
 */
export function ReceiptPage({ id: given }: { id?: number } = {}) {
  const { t } = useTranslation();
  const routeId = useParams().id;
  const param = given ? String(given) : (routeId ?? '');
  const isNew = param === 'new';
  const id = isNew ? Number.NaN : Number.parseInt(param, 10);
  const location = useLocation();
  const canManage = useHasPermission('inventory.receipts.manage');
  const receipt = useReceipt(id, !Number.isNaN(id));
  /** The receipt this page created: the form that made it carries on with it. */
  const created = useRef<number | null>(null);
  const onCreated = (newId: number) => {
    created.current = newId;
  };

  if (isNew) {
    if (!canManage)
      return <RequirePermission permission="inventory.receipts.manage">{null}</RequirePermission>;
    return <ReceiptScreen key="new" detail={null} focusScan={false} onCreated={onCreated} />;
  }
  const loadProblem = problemFromError(receipt.error);
  if (loadProblem || !receipt.data) {
    return (
      <div>
        <PageHeader dense title={t('inventory.receipts.title')} />
        {loadProblem ? (
          <ProblemAlert problem={loadProblem} />
        ) : (
          <>
            <p className="sr-only">{t('common.loading')}</p>
            <div aria-hidden className="flex flex-col gap-2">
              <div className="h-19 animate-pulse rounded-xl bg-card shadow-card" />
              <ListCard>
                <table className="w-full">
                  <tbody>
                    <SkeletonRows columns={7} rows={7} />
                  </tbody>
                </table>
              </ListCard>
            </div>
          </>
        )}
      </div>
    );
  }
  return (
    <ReceiptScreen
      key={created.current === id ? 'new' : String(id)}
      detail={receipt.data}
      focusScan={wantsScanFocus(location.state)}
      onCreated={onCreated}
    />
  );
}

function ReceiptScreen(props: {
  detail: ReceiptDetail | null;
  focusScan: boolean;
  onCreated: (id: number) => void;
}) {
  const { t } = useTranslation();
  const { detail } = props;
  /** The form places the title: a draft's window holds it, with what only the draft knows. */
  const head = (extra?: { meta?: ReactNode; actions?: ReactNode }) => (
    <PageHeader
      dense
      title={
        detail === null
          ? t('inventory.receipt.newTitle')
          : (detail.number ?? unnumberedTitle(t, detail.status, detail.id))
      }
      actions={extra?.actions}
      meta={
        detail ? (
          <>
            <DocStatusBadge status={detail.status} />
            {detail.costingStatus ? (
              <Badge variant={detail.costingStatus === 'PENDING' ? 'warning' : 'outline'}>
                {t(`inventory.costingStatus.${detail.costingStatus}`)}
              </Badge>
            ) : null}
            {detail.effectiveDate ? (
              <span>{t('inventory.postedOn', { date: detail.effectiveDate })}</span>
            ) : null}
            <NextStep step={receiptNextStep(t, detail)} />
            <NoteReadingLink receiptId={detail.id} />
            {extra?.meta}
          </>
        ) : undefined
      }
    />
  );
  return (
    <ReceiptForm
      detail={detail}
      focusScan={props.focusScan}
      onCreated={props.onCreated}
      head={head}
    />
  );
}

/** A receipt made of a read delivery note (ADR-0210) links to the note's pages and what was read. */
function NoteReadingLink({ receiptId }: { receiptId: number }) {
  const { t } = useTranslation();
  const reading = useReceiptNoteReading(receiptId);
  const readingId = reading.data?.readingId ?? null;
  if (readingId === null) return null;
  return (
    <Link
      to={`/inventory/receipts/notes/${readingId}`}
      className="inline-flex items-center gap-1 underline underline-offset-4"
    >
      <FileText aria-hidden className="size-3.5" />
      {t('inventory.noteReading.ofReceipt')}
    </Link>
  );
}
