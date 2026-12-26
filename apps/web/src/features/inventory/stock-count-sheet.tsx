import { addDays, businessDate, businessMonthStart } from '@tugeel/shared/time';
import { ClipboardCheck, FileDown, Maximize2, Minimize2, Printer, Video } from 'lucide-react';
import { Fragment, type ReactNode, useDeferredValue, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { EmptyState, FilterBar, ListCard, SearchField, SegmentedControl } from '@/components/list';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { NativeSelect } from '@/components/native-select';
import { ProblemAlert } from '@/components/problem-alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { categoryPaths } from '@/features/catalog/category-tree';
import { useCategories } from '@/features/catalog/api';
import { DateRangeFilter } from '@/features/finance/date-range-filter';
import { useStockBalanceLines } from '@/features/reports/books/book-api';
import { quantity, regularQty } from '@/features/reports/books/book-format';
import { stockDocHref } from '@/features/reports/books/book-links';
import { ReceiptBonusRow } from '@/features/reports/books/receipt-bonus-row';
import { useSegments } from '@/features/segments/api';
import { formatUbDateTime } from '@/lib/dayjs';
import { formatMnt, formatQty } from '@/lib/money';
import { problemFromError } from '@/lib/problem';
import { toast } from '@/lib/toast';
import { cn } from '@/lib/utils';
import {
  SHEET_FILTERS,
  type StockCountDetail,
  type StockCountSheetFilter,
  type StockCountSheetQuery,
  type StockCountSheetRow,
  type StockCountSheetTotals,
  useStockCountLineEntries,
  useStockCountMutations,
  useStockCountSheet,
} from './counts-api';
import { useWarehouseOptions } from './helpers';
import {
  doneAnotherDay,
  doneTime,
  movementsPrintHref,
  movementSums,
  movementTypes,
} from './product-movements';
import { WarehouseSelect } from './shared';
import {
  countersLine,
  groupSheet,
  SHEET_GROUPINGS,
  type SheetGrouping,
  sheetSearch,
  signedMnt,
  signedQty,
  sumsOf,
} from './stock-count-helpers';

// The count sheet (ADR-0177), drawn after the old system's «Тооллогын хуудас»: the tiles over the
// whole count, the views and filters, the products by supplier with their difference at the
// selling price and a reason each, a product's report on a click, and the sheet on paper.

const KINDS = ['WHOLESALE', 'STORE'] as const;
const isZero = (value: string) => new RegExp('^-?0(\\.0+)?$').test(value);
const tone = (value: string | null) =>
  value === null || isZero(value)
    ? undefined
    : value.startsWith('-')
      ? 'text-destructive'
      : 'text-success';
const canZero = (row: StockCountSheetRow) => row.countedQty === null && isZero(row.pendingQty);
const NUM = 'text-right font-mono tabular-nums';

/** The count of each view, from the tiles: «Тааараагүй 207». */
function viewCount(totals: StockCountSheetTotals, view: StockCountSheetFilter): number {
  switch (view) {
    case 'DIFFERENT':
      return totals.different;
    case 'MATCHED':
      return totals.matched;
    case 'UNLISTED':
      return totals.unlisted;
    case 'FOREIGN':
      return totals.foreign;
    case 'UNCOUNTED':
      return totals.uncounted;
    case 'ALL':
      return totals.lines;
  }
}

const idOf = (value: string) => (value ? Number.parseInt(value, 10) : undefined);

export function CountSheet({
  detail,
  mayEdit,
  mayZero,
}: {
  detail: StockCountDetail;
  /** Reasons are written while the count is counted or reviewed, by its approver. */
  mayEdit: boolean;
  /** Uncounted products are counted as none, by its approver; on a posted count this posts too. */
  mayZero: boolean;
}) {
  const { t } = useTranslation();
  const [filter, setFilter] = useState<StockCountSheetFilter>('DIFFERENT');
  const [grouping, setGrouping] = useState<SheetGrouping>('SUPPLIER');
  const [text, setText] = useState('');
  const q = useDeferredValue(text.trim());
  const [supplierId, setSupplierId] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [segmentId, setSegmentId] = useState('');
  const query: StockCountSheetQuery = {
    filter,
    ...(q ? { q } : {}),
    ...(supplierId ? { supplierId: idOf(supplierId) } : {}),
    ...(categoryId ? { categoryId: idOf(categoryId) } : {}),
    ...(segmentId ? { segmentId: idOf(segmentId) } : {}),
  };
  const sheet = useStockCountSheet(detail.id, query, detail.status === 'COUNTING');
  const categories = useCategories();
  const segments = useSegments('PRODUCT');
  const categoryOptions = useMemo(
    () =>
      [...categoryPaths(categories.data ?? [])]
        .map(([id, path]) => ({ id, path }))
        .sort((a, b) => a.path.localeCompare(b.path, 'mn')),
    [categories.data],
  );

  // The product report's place and period: the count's warehouse, from the start of its month.
  const started = detail.startedAt ? businessDate(new Date(detail.startedAt)) : businessDate();
  const [reportWarehouse, setReportWarehouse] = useState<number | undefined>(detail.warehouseId);
  const [from, setFrom] = useState<string | undefined>(
    businessMonthStart(new Date(`${started}T12:00:00+08:00`)),
  );
  const [to, setTo] = useState<string | undefined>(detail.effectiveDate ?? businessDate());
  const warehouses = useWarehouseOptions(KINDS);
  const [opened, setOpened] = useState<StockCountSheetRow | null>(null);
  const [large, setLarge] = useLarge();

  const data = sheet.data;
  const rows = useMemo(() => data?.rows ?? [], [data]);
  const groups = useMemo(() => groupSheet(rows, grouping), [rows, grouping]);
  const shown = useMemo(() => sumsOf(rows), [rows]);
  // «0 болгох»: only what nobody has counted, neither sent nor still on a counter's phone.
  const mutations = useStockCountMutations();
  const [ticked, setTicked] = useState<ReadonlySet<number>>(new Set());
  const [zeroing, setZeroing] = useState(false);
  const picking = mayZero && filter === 'UNCOUNTED';
  const pickable = picking ? rows.filter(canZero) : [];
  const chosen = pickable.filter((row) => ticked.has(row.lineId)).map((row) => row.lineId);
  const tick = (lineIds: readonly number[], on: boolean) =>
    setTicked((before) => {
      const next = new Set(before);
      for (const lineId of lineIds) {
        if (on) next.add(lineId);
        else next.delete(lineId);
      }
      return next;
    });
  // Numbered in the order the blocks show them, whatever they are grouped by.
  const numbers = useMemo(
    () =>
      new Map(groups.flatMap((group) => group.rows).map((row, index) => [row.lineId, index + 1])),
    [groups],
  );
  const printHref = (pdf: boolean) =>
    `/inventory/counts/${detail.id}/print?${sheetSearch({ ...query, group: grouping })}${pdf ? '&pdf=1' : ''}`;

  return (
    <section className="flex flex-col gap-3">
      {data ? <SheetTiles totals={data.totals} /> : null}
      {data && data.totals.unpriced > 0 ? (
        <p className="text-[0.8125rem] text-muted-foreground">
          {t('inventory.counts.sheet.unpriced', { count: data.totals.unpriced })}
        </p>
      ) : null}

      {/*
        Two rows of filters down to a till PC (ADR-0201): the views with the paper, then what
        narrows the sheet. The product report's place and period stand in the report they steer.
      */}
      {/*
        «Томоор харах» (owner 2026-12-16): the views, the filters and the sheet take the whole window,
        above the counters and the tiles, so a PC shows many rows at once. Esc or the button goes back.
      */}
      <div
        className={
          large
            ? 'fixed inset-0 z-[45] flex flex-col gap-3 bg-background p-3 sm:p-4 print:static'
            : 'contents'
        }
      >
        <FilterBar
          className="mb-0"
          end={
            <>
              <Button
                variant={large ? 'default' : 'outline'}
                size="sm"
                aria-pressed={large}
                onClick={() => setLarge(!large)}
              >
                {large ? <Minimize2 /> : <Maximize2 />}
                {large ? t('inventory.counts.sheet.shrink') : t('inventory.counts.sheet.enlarge')}
              </Button>
              <Button variant="outline" size="sm" asChild>
                <a href={printHref(true)} target="_blank" rel="noreferrer">
                  <FileDown />
                  {t('inventory.counts.sheet.pdf')}
                </a>
              </Button>
              <Button size="sm" asChild>
                <a href={printHref(false)} target="_blank" rel="noreferrer">
                  <Printer />
                  {t('inventory.counts.sheet.print')}
                </a>
              </Button>
            </>
          }
        >
          <SegmentedControl
            name={t('inventory.counts.lines.filter')}
            options={SHEET_FILTERS}
            value={filter}
            label={(value) =>
              data
                ? t('inventory.counts.sheet.viewCount', {
                    view: t(`inventory.counts.sheet.views.${value}`),
                    count: viewCount(data.totals, value),
                  })
                : t(`inventory.counts.sheet.views.${value}`)
            }
            onChange={setFilter}
          />
          <SegmentedControl
            name={t('inventory.counts.sheet.groupBy')}
            options={SHEET_GROUPINGS}
            value={grouping}
            label={(value) => t(`inventory.counts.sheet.groupings.${value}`)}
            onChange={setGrouping}
          />
        </FilterBar>
        <FilterBar
          className="mb-0"
          end={
            picking ? (
              <Button size="sm" disabled={chosen.length === 0} onClick={() => setZeroing(true)}>
                {t('inventory.counts.sheet.zero.button', { count: chosen.length })}
              </Button>
            ) : undefined
          }
        >
          <SearchField
            className="sm:w-56 xl:w-72"
            aria-label={t('common.search')}
            placeholder={t('inventory.counts.searchProduct')}
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
          <NativeSelect
            variant="filter"
            className="max-w-52 xl:max-w-60"
            aria-label={t('inventory.counts.sheet.supplier')}
            value={supplierId}
            onChange={(event) => setSupplierId(event.target.value)}
          >
            <option value="">{t('inventory.counts.sheet.allSuppliers')}</option>
            {(data?.suppliers ?? []).map((row) => (
              <option key={row.id} value={row.id}>
                {row.name}
              </option>
            ))}
          </NativeSelect>
          <NativeSelect
            variant="filter"
            className="max-w-52 xl:max-w-60"
            aria-label={t('inventory.counts.categories')}
            value={categoryId}
            onChange={(event) => setCategoryId(event.target.value)}
          >
            <option value="">{t('inventory.counts.sheet.allCategories')}</option>
            {categoryOptions.map((row) => (
              <option key={row.id} value={row.id}>
                {row.path}
              </option>
            ))}
          </NativeSelect>
          <NativeSelect
            variant="filter"
            className="max-w-52"
            aria-label={t('inventory.counts.segment')}
            value={segmentId}
            onChange={(event) => setSegmentId(event.target.value)}
          >
            <option value="">{t('inventory.counts.sheet.allSegments')}</option>
            {(segments.data ?? []).map((row) => (
              <option key={row.id} value={row.id}>
                {row.name}
              </option>
            ))}
          </NativeSelect>
        </FilterBar>

        <ProblemAlert problem={problemFromError(sheet.error)} onRetry={sheet.refetch} />
        <ListCard scroll={!large} fill={large}>
          {/*
          Below the laptops the nine columns stand closer (0.5rem a side), the code, the stock, the
          price and the amount keep what their values need and the reason loses its 22rem: the
          sheet then fits a till PC's card with the reason's field on it (ADR-0201). The name takes
          what is left and breaks.
        */}
          <Table className="max-xl:[&_td]:px-2 max-xl:[&_th]:px-2">
            <TableHeader className="sticky top-0 z-10 bg-card">
              <TableRow>
                <TableHead className={cn('text-right', picking ? 'w-20' : 'w-12')}>
                  {picking ? (
                    <span className="flex items-center justify-between gap-2">
                      <Checkbox
                        aria-label={t('common.selectAll')}
                        checked={
                          chosen.length === 0
                            ? false
                            : chosen.length === pickable.length
                              ? true
                              : 'indeterminate'
                        }
                        disabled={pickable.length === 0}
                        onCheckedChange={(checked) =>
                          tick(
                            pickable.map((row) => row.lineId),
                            checked === true,
                          )
                        }
                      />
                      {t('inventory.counts.sheet.no')}
                    </span>
                  ) : (
                    t('inventory.counts.sheet.no')
                  )}
                </TableHead>
                <TableHead className="w-28 max-xl:w-20">
                  {t('inventory.counts.sheet.code')}
                </TableHead>
                <TableHead>{t('inventory.counts.sheet.name')}</TableHead>
                <TableHead className="w-24 text-right max-xl:w-20">
                  {t('inventory.counts.expected')}
                  {detail.balanceDate ? (
                    <span className="block text-xs font-normal text-muted-foreground tabular-nums">
                      {detail.balanceDate}
                    </span>
                  ) : null}
                </TableHead>
                <TableHead className="w-24 text-right">{t('inventory.counts.counted')}</TableHead>
                <TableHead className="w-20 text-right">
                  {t('inventory.counts.difference')}
                </TableHead>
                <TableHead className="w-24 text-right max-xl:w-[5.25rem]">
                  {t('inventory.counts.sheet.price')}
                </TableHead>
                <TableHead className="w-28 text-right max-xl:w-[6.5rem]">
                  {t('inventory.counts.sheet.amount')}
                </TableHead>
                <TableHead className="xl:w-[22rem]">{t('inventory.counts.sheet.reason')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {groups.map((group) => (
                <Fragment key={group.key}>
                  <TableRow className="bg-success-soft/50 hover:bg-success-soft/50">
                    <TableCell colSpan={9} className="py-1.5">
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[0.8125rem]">
                        <span className="font-semibold">
                          {group.name ??
                            (grouping === 'COUNTER'
                              ? t('inventory.counts.sheet.noCounter')
                              : t('inventory.counts.sheet.noSupplier'))}
                        </span>
                        <span className="text-muted-foreground">
                          {t('inventory.counts.sheet.groupCount', { count: group.rows.length })}
                        </span>
                        <span className="ml-auto flex flex-wrap gap-x-3">
                          <GroupSum
                            label={t('inventory.counts.sheet.surplus')}
                            qty={group.surplusQty}
                            amount={group.surplusAmount}
                          />
                          <GroupSum
                            label={t('inventory.counts.sheet.shortage')}
                            qty={group.shortageQty}
                            amount={group.shortageAmount}
                          />
                          <span className={cn('font-medium', tone(group.netAmount))}>
                            {t('inventory.counts.sheet.netShort', {
                              amount: signedMnt(group.netAmount),
                            })}
                          </span>
                        </span>
                      </div>
                    </TableCell>
                  </TableRow>
                  {group.rows.map((row) => (
                    <SheetRow
                      key={row.lineId}
                      index={numbers.get(row.lineId) ?? 0}
                      row={row}
                      countId={detail.id}
                      mayEdit={mayEdit}
                      onOpen={() => setOpened(row)}
                      {...(picking
                        ? {
                            ticked: ticked.has(row.lineId),
                            onTick: (on: boolean) => tick([row.lineId], on),
                          }
                        : {})}
                    />
                  ))}
                </Fragment>
              ))}
              {rows.length > 0 ? (
                <TableRow className="bg-muted/60 font-medium hover:bg-muted/60">
                  {/* Below the laptops it breaks too: unbroken, it set the width of its five columns. */}
                  <TableCell colSpan={5} className="text-right max-xl:whitespace-normal">
                    {t('inventory.counts.sheet.shownTotal', {
                      surplusQty: signedQty(shown.surplusQty),
                      surplusAmount: signedMnt(shown.surplusAmount),
                      shortageQty: signedQty(shown.shortageQty),
                      shortageAmount: signedMnt(shown.shortageAmount),
                    })}
                  </TableCell>
                  <TableCell className={cn(NUM, tone(shown.netQty))}>
                    {signedQty(shown.netQty)}
                  </TableCell>
                  <TableCell />
                  <TableCell className={cn(NUM, tone(shown.netAmount))}>
                    {signedMnt(shown.netAmount)}
                  </TableCell>
                  <TableCell />
                </TableRow>
              ) : null}
            </TableBody>
          </Table>
          {!sheet.isPending && rows.length === 0 ? (
            <EmptyState
              icon={ClipboardCheck}
              title={
                detail.scopeMode === 'SCANNED' && filter === 'ALL' && q === ''
                  ? t('inventory.counts.lines.emptyScanned')
                  : t('inventory.counts.lines.empty')
              }
            />
          ) : null}
          {data?.truncated ? (
            <p className="px-4 py-2 text-[0.8125rem] text-muted-foreground">
              {t('inventory.counts.sheet.truncated')}
            </p>
          ) : null}
        </ListCard>
      </div>

      <ConfirmDialog
        open={zeroing}
        variant="default"
        title={t('inventory.counts.sheet.zero.title', { count: chosen.length })}
        description={
          detail.status === 'APPROVED'
            ? t('inventory.counts.sheet.zero.textPosted', { date: detail.effectiveDate ?? '' })
            : t('inventory.counts.sheet.zero.text')
        }
        confirmLabel={t('inventory.counts.sheet.zero.confirm')}
        pending={mutations.zero.isPending}
        disabled={chosen.length === 0}
        problem={problemFromError(mutations.zero.error)}
        onClose={() => {
          setZeroing(false);
          mutations.zero.reset();
        }}
        onConfirm={() =>
          mutations.zero.mutate(
            { id: detail.id, lineIds: chosen },
            {
              onSuccess: (count) => {
                setZeroing(false);
                setTicked(new Set());
                toast.success(t('inventory.counts.sheet.zero.done', { count }));
              },
            },
          )
        }
      />

      <Dialog open={opened !== null} onOpenChange={(open) => (open ? undefined : setOpened(null))}>
        {opened ? (
          <ProductReportDialog
            countId={detail.id}
            row={opened}
            warehouseId={reportWarehouse}
            from={from ?? addDays(businessDate(), -30)}
            to={to ?? businessDate()}
            onClose={() => setOpened(null)}
            steer={
              <>
                <WarehouseSelect
                  variant="filter"
                  label={t('inventory.counts.sheet.reportWarehouse')}
                  options={warehouses.options}
                  value={reportWarehouse}
                  onChange={setReportWarehouse}
                  emptyLabel={t('inventory.allWarehouses')}
                />
                <DateRangeFilter
                  label={t('inventory.counts.sheet.period')}
                  fromLabel={t('inventory.counts.variance.from')}
                  toLabel={t('inventory.counts.variance.to')}
                  from={from}
                  to={to}
                  onFrom={setFrom}
                  onTo={setTo}
                />
              </>
            }
          />
        ) : null}
      </Dialog>
    </section>
  );
}

/**
 * Whether the sheet fills the window: kept for the next count on this computer, ended by Esc when no
 * dialog is open over it; the page under it does not scroll meanwhile.
 */
function useLarge(): [boolean, (next: boolean) => void] {
  const [large, setLargeState] = useState(() => {
    try {
      return localStorage.getItem(LARGE_KEY) === '1';
    } catch {
      return false;
    }
  });
  const setLarge = (next: boolean) => {
    setLargeState(next);
    try {
      localStorage.setItem(LARGE_KEY, next ? '1' : '0');
    } catch {
      // A browser without storage keeps the choice for this page only.
    }
  };
  useEffect(() => {
    if (!large) return;
    const body = document.body;
    const before = body.style.overflow;
    body.style.overflow = 'hidden';
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
      setLargeState(false);
      try {
        localStorage.setItem(LARGE_KEY, '0');
      } catch {
        // As above.
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      body.style.overflow = before;
      window.removeEventListener('keydown', onKey);
    };
  }, [large]);
  return [large, setLarge];
}

const LARGE_KEY = 'bto.stockCountSheet.large';

function GroupSum(props: { label: string; qty: string; amount: string }) {
  const { t } = useTranslation();
  if (isZero(props.qty)) return null;
  return (
    <span className={tone(props.qty)}>
      {t('inventory.counts.sheet.groupSum', {
        label: props.label,
        qty: signedQty(props.qty),
        amount: signedMnt(props.amount),
      })}
    </span>
  );
}

/** The six tiles over the whole count, whatever the view. */
export function SheetTiles({ totals }: { totals: StockCountSheetTotals }) {
  const { t } = useTranslation();
  const tiles = [
    {
      label: t('inventory.counts.sheet.tiles.lines'),
      value: String(totals.lines),
      sub: t('inventory.counts.sheet.tiles.linesSub', {
        counted: totals.counted,
        uncounted: totals.uncounted,
      }),
    },
    {
      label: t('inventory.counts.sheet.tiles.matched'),
      value: String(totals.matched),
      valueTone: 'text-success',
    },
    {
      label: t('inventory.counts.sheet.tiles.different'),
      value: String(totals.different),
      valueTone: totals.different > 0 ? 'text-warning' : undefined,
      sub: t('inventory.counts.sheet.tiles.differentSub', {
        surplus: totals.surplusLines,
        shortage: totals.shortageLines,
      }),
    },
    {
      label: t('inventory.counts.sheet.surplus'),
      value: t('inventory.counts.sheet.tiles.pieces', { qty: signedQty(totals.surplusQty) }),
      valueTone: tone(totals.surplusQty),
      sub: signedMnt(totals.surplusAmount),
    },
    {
      label: t('inventory.counts.sheet.shortage'),
      value: t('inventory.counts.sheet.tiles.pieces', { qty: signedQty(totals.shortageQty) }),
      valueTone: tone(totals.shortageQty),
      sub: signedMnt(totals.shortageAmount),
    },
    {
      label: t('inventory.counts.sheet.tiles.net'),
      value: signedMnt(totals.netAmount),
      valueTone: tone(totals.netAmount),
      sub: t('inventory.counts.sheet.tiles.pieces', { qty: signedQty(totals.netQty) }),
    },
  ];
  return (
    // One row from a till PC up (ADR-0201): two of them stood between the page's top and the sheet.
    <div className="grid grid-cols-2 gap-2 md:grid-cols-3 lg:grid-cols-6">
      {tiles.map((tile) => (
        <div
          key={tile.label}
          className="rounded-xl bg-card px-3 py-2 shadow-card ring-1 ring-black/[0.06]"
        >
          <div className="text-[0.75rem] text-muted-foreground">{tile.label}</div>
          <div className={cn('font-mono text-lg font-semibold tabular-nums', tile.valueTone)}>
            {tile.value}
          </div>
          {tile.sub ? <div className="text-[0.75rem] text-muted-foreground">{tile.sub}</div> : null}
        </div>
      ))}
    </div>
  );
}

function SheetRow(props: {
  index: number;
  row: StockCountSheetRow;
  countId: number;
  mayEdit: boolean;
  onOpen: () => void;
  /** «0 болгох» in the uncounted view: whether the row is ticked, and its tick. */
  ticked?: boolean;
  onTick?: (on: boolean) => void;
}) {
  const { t } = useTranslation();
  const { row } = props;
  const open = {
    className: 'cursor-pointer',
    onClick: props.onOpen,
  };
  return (
    <TableRow
      tabIndex={0}
      onKeyDown={(event) => {
        if (event.key === 'Enter' && event.target === event.currentTarget) props.onOpen();
      }}
    >
      {props.onTick ? (
        <TableCell className="text-right text-muted-foreground">
          <span className="flex items-center justify-between gap-2">
            <Checkbox
              aria-label={t('inventory.counts.sheet.zero.tick', { name: row.name })}
              checked={props.ticked === true}
              disabled={!canZero(row)}
              onCheckedChange={(checked) => props.onTick?.(checked === true)}
            />
            {props.index}
          </span>
        </TableCell>
      ) : (
        <TableCell {...open} className={cn(open.className, 'text-right text-muted-foreground')}>
          {props.index}
        </TableCell>
      )}
      <TableCell {...open} className={cn(open.className, 'font-mono text-primary')}>
        {row.sku}
      </TableCell>
      {/* Below the laptops a name breaks instead of pushing the reason's field off the card. */}
      <TableCell {...open} className={cn(open.className, 'max-xl:whitespace-normal')}>
        <span className="font-medium">{row.name}</span>
        <span className="ml-2 inline-flex flex-wrap gap-1 align-middle">
          {row.listed ? null : <Badge variant="outline">{t('inventory.counts.sheet.added')}</Badge>}
          {row.belongs ? null : (
            <Badge variant="warning">
              {row.homeWarehouseName
                ? t('inventory.counts.sheet.foreignHome', { warehouse: row.homeWarehouseName })
                : t('inventory.counts.sheet.foreign')}
            </Badge>
          )}
          {row.corrected ? (
            <Badge variant="secondary">{t('inventory.counts.sheet.corrected')}</Badge>
          ) : null}
          {isZero(row.movedDuring) ? null : (
            <Badge variant="secondary">
              {t('inventory.counts.lines.movedDuring', { qty: signedQty(row.movedDuring) })}
            </Badge>
          )}
          {isZero(row.movedAfter) ? null : (
            <Badge variant="warning">
              {t('inventory.counts.lines.movedAfter', { qty: signedQty(row.movedAfter) })}
            </Badge>
          )}
        </span>
        {row.counters.length > 0 ? (
          <span className="block text-[0.75rem] text-muted-foreground">
            {t('inventory.counts.sheet.countedBy', { names: countersLine(row) })}
          </span>
        ) : null}
      </TableCell>
      <TableCell {...open} className={cn(open.className, NUM)}>
        {row.expectedQty === null ? '' : formatQty(row.expectedQty)}
      </TableCell>
      <TableCell
        {...(props.mayEdit ? {} : open)}
        className={cn(props.mayEdit ? 'py-1' : open.className, NUM)}
      >
        {props.mayEdit ? (
          <CountedInput
            key={`${row.lineId}:${row.countedQty ?? ''}`}
            countId={props.countId}
            row={row}
          />
        ) : row.countedQty === null ? (
          ''
        ) : (
          formatQty(row.countedQty)
        )}
        {isZero(row.pendingQty) ? null : (
          <span className="block text-[0.75rem] text-muted-foreground">
            {t('inventory.counts.lines.pending', { qty: formatQty(row.pendingQty) })}
          </span>
        )}
      </TableCell>
      <TableCell
        {...open}
        className={cn(open.className, NUM, 'font-medium', tone(row.differenceQty))}
      >
        {row.differenceQty === null ? '' : signedQty(row.differenceQty)}
      </TableCell>
      <TableCell {...open} className={cn(open.className, NUM)}>
        {row.salePrice === null ? '' : formatMnt(row.salePrice)}
      </TableCell>
      <TableCell {...open} className={cn(open.className, NUM, tone(row.differenceAmount))}>
        {row.differenceAmount === null ? '' : signedMnt(row.differenceAmount)}
      </TableCell>
      <TableCell className="py-1">
        {props.mayEdit ? (
          <ReasonInput
            key={`${row.lineId}:${row.reason ?? ''}`}
            countId={props.countId}
            row={row}
          />
        ) : (
          <span className="text-[0.8125rem]">{row.reason ?? ''}</span>
        )}
      </TableCell>
    </TableRow>
  );
}

const COUNTED = /^\d{1,10}(\.\d{1,3})?$/;

/** The counted quantity, corrected when the box is left with another number (ADR-0181). */
function CountedInput({ countId, row }: { countId: number; row: StockCountSheetRow }) {
  const { t } = useTranslation();
  const mutations = useStockCountMutations();
  const shown = row.countedQty === null ? '' : formatQty(row.countedQty);
  const [value, setValue] = useState(shown);
  const [failed, setFailed] = useState(false);
  const save = () => {
    const typed = value.trim().replaceAll(',', '');
    if (typed === '' || typed === shown.replaceAll(',', '')) {
      setValue(shown);
      setFailed(false);
      return;
    }
    if (!COUNTED.test(typed)) {
      setFailed(true);
      return;
    }
    setFailed(false);
    mutations.counted.mutate(
      { id: countId, lineId: row.lineId, qty: typed },
      { onError: () => setFailed(true) },
    );
  };
  return (
    <Input
      aria-label={t('inventory.counts.sheet.countedFor', { name: row.name })}
      aria-invalid={failed || undefined}
      title={failed ? t('inventory.counts.sheet.countedFailed') : undefined}
      className="ml-auto h-8 w-24 text-right tabular-nums max-xl:w-20"
      inputMode="decimal"
      value={value}
      onChange={(event) => setValue(event.target.value)}
      onFocus={(event) => event.currentTarget.select()}
      onBlur={save}
      onKeyDown={(event) => {
        if (event.key === 'Enter') event.currentTarget.blur();
        if (event.key === 'Escape') setValue(shown);
      }}
    />
  );
}

/** The reason, saved when the box is left with another text. */
function ReasonInput({ countId, row }: { countId: number; row: StockCountSheetRow }) {
  const { t } = useTranslation();
  const mutations = useStockCountMutations();
  const [value, setValue] = useState(row.reason ?? '');
  const [failed, setFailed] = useState(false);
  const placeholder =
    row.differenceQty === null || isZero(row.differenceQty)
      ? t('inventory.counts.sheet.reasonPlaceholder')
      : row.differenceQty.startsWith('-')
        ? t('inventory.counts.sheet.shortageReason')
        : t('inventory.counts.sheet.surplusReason');
  const save = () => {
    if (value.trim() === (row.reason ?? '')) return;
    setFailed(false);
    mutations.reason.mutate(
      { id: countId, lineId: row.lineId, reason: value },
      { onError: () => setFailed(true) },
    );
  };
  return (
    <Input
      aria-label={t('inventory.counts.sheet.reasonFor', { name: row.name })}
      aria-invalid={failed || undefined}
      title={failed ? t('inventory.counts.sheet.reasonFailed') : undefined}
      className="h-8 text-[0.8125rem]"
      value={value}
      maxLength={500}
      placeholder={placeholder}
      onChange={(event) => setValue(event.target.value)}
      onBlur={save}
      onKeyDown={(event) => {
        if (event.key === 'Enter') event.currentTarget.blur();
      }}
    />
  );
}

const time = (value: string) => formatUbDateTime(Date.parse(value));

/**
 * One product: its stock report for the chosen place, period and kind of
 * movement, and who counted it. Its paper carries the movements alone. `steer`: the
 * place and the period, chosen where they show; the sheet keeps them from product to product.
 */
function ProductReportDialog(props: {
  countId: number;
  row: StockCountSheetRow;
  warehouseId: number | undefined;
  from: string;
  to: string;
  steer: ReactNode;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { row } = props;
  const report = useStockBalanceLines(
    {
      from: props.from,
      to: props.to,
      ...(props.warehouseId === undefined ? {} : { warehouseIds: [props.warehouseId] }),
    },
    { productId: row.productId },
  );
  const entries = useStockCountLineEntries(props.countId, row.lineId);
  // The entry whose clip plays under its row (ADR-0282).
  const [playing, setPlaying] = useState<number | null>(null);
  const [type, setType] = useState('');
  const all = report.data?.rows ?? [];
  const types = movementTypes(all);
  const lines = type === '' ? all : all.filter((line) => line.docType === type);
  const sums = movementSums(lines);
  const typeName = (code: string) => t(`reports.books.docTypes.${code}`, { defaultValue: code });
  const printHref = (pdf: boolean) =>
    movementsPrintHref(
      {
        productId: row.productId,
        from: props.from,
        to: props.to,
        warehouseId: props.warehouseId,
        type,
      },
      pdf,
    );
  return (
    // Nothing here is work to lose: the place and the period are the sheet's, kept as chosen.
    <DialogContent closeLabel={t('common.close')} size="xl" guard={false}>
      <DialogHeader>
        <DialogTitle>{row.name}</DialogTitle>
        <DialogDescription>
          {t('inventory.counts.sheet.reportSummary', {
            sku: row.sku,
            from: props.from,
            to: props.to,
          })}
        </DialogDescription>
      </DialogHeader>
      <div className="flex max-h-[65vh] flex-col gap-4 overflow-y-auto">
        <ProblemAlert problem={problemFromError(report.error) ?? problemFromError(entries.error)} />
        <section className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="w-full text-sm font-medium">{t('inventory.counts.line.report')}</h3>
            <NativeSelect
              variant="filter"
              aria-label={t('inventory.counts.sheet.movements.type')}
              value={type}
              onChange={(event) => setType(event.target.value)}
            >
              <option value="">{t('inventory.counts.sheet.movements.allTypes')}</option>
              {(type === '' || types.some((entry) => entry.type === type)
                ? types
                : [...types, { type, count: 0 }]
              ).map((entry) => (
                <option key={entry.type} value={entry.type}>
                  {t('inventory.counts.sheet.movements.typeCount', {
                    type: typeName(entry.type),
                    count: entry.count,
                  })}
                </option>
              ))}
            </NativeSelect>
            {props.steer}
          </div>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('inventory.date')}</TableHead>
                <TableHead>{t('inventory.counts.sheet.movements.time')}</TableHead>
                <TableHead>{t('inventory.counts.line.document')}</TableHead>
                <TableHead className="text-right">{t('inventory.counts.sheet.in')}</TableHead>
                <TableHead className="text-right">{t('inventory.counts.sheet.out')}</TableHead>
                <TableHead className="text-right">{t('inventory.counts.sheet.balance')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              <TableRow className="bg-muted/40 hover:bg-muted/40">
                <TableCell colSpan={5} className="font-medium">
                  {t('inventory.counts.sheet.opening', { date: props.from })}
                </TableCell>
                <TableCell className={NUM}>
                  {report.data ? formatQty(report.data.openingQty) : ''}
                </TableCell>
              </TableRow>
              {lines.map((line, index) => {
                const href = stockDocHref(line.docType, line.docId);
                const label = `${typeName(line.docType)} ${line.docNumber ?? ''}`.trim();
                return (
                  <Fragment key={`${line.docType}:${line.docId}:${index}`}>
                    <TableRow>
                      <TableCell className="font-mono">{line.date}</TableCell>
                      <TableCell className="font-mono text-muted-foreground">
                        {doneTime(line)}
                      </TableCell>
                      <TableCell>
                        {href ? (
                          <Link
                            to={href}
                            className="font-medium underline-offset-4 hover:underline"
                          >
                            {label}
                          </Link>
                        ) : (
                          label
                        )}
                        {props.warehouseId === undefined ? (
                          <span className="ml-2 text-[0.75rem] text-muted-foreground">
                            {line.warehouseName}
                          </span>
                        ) : null}
                      </TableCell>
                      <TableCell className={NUM}>
                        {quantity(regularQty(line.inQty, line.freeInQty))}
                      </TableCell>
                      <TableCell className={NUM}>
                        {isZero(line.outQty) ? '' : formatQty(line.outQty)}
                      </TableCell>
                      <TableCell className={NUM}>{formatQty(line.balanceQty)}</TableCell>
                    </TableRow>
                    <ReceiptBonusRow freeInQty={line.freeInQty} quantityColumn={4} columns={6} />
                  </Fragment>
                );
              })}
              {lines.length > 0 ? (
                <TableRow className="font-medium hover:bg-transparent">
                  <TableCell colSpan={3}>
                    {type === ''
                      ? t('inventory.counts.sheet.movements.total')
                      : t('inventory.counts.sheet.movements.totalOf', { type: typeName(type) })}
                  </TableCell>
                  <TableCell className={NUM}>{formatQty(sums.inQty)}</TableCell>
                  <TableCell className={NUM}>{formatQty(sums.outQty)}</TableCell>
                  <TableCell />
                </TableRow>
              ) : null}
              <TableRow className="bg-muted/40 font-medium hover:bg-muted/40">
                <TableCell colSpan={5}>
                  {t('inventory.counts.sheet.closing', { date: props.to })}
                </TableCell>
                <TableCell className={NUM}>
                  {report.data ? formatQty(report.data.closingQty) : ''}
                </TableCell>
              </TableRow>
            </TableBody>
          </Table>
          {report.data && lines.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {t('inventory.counts.sheet.movements.none')}
            </p>
          ) : null}
          {lines.some(doneAnotherDay) ? (
            <p className="text-[0.8125rem] text-muted-foreground">
              {t('inventory.counts.sheet.movements.otherDay')}
            </p>
          ) : null}
          {report.isPending ? (
            <p className="text-sm text-muted-foreground">{t('common.loading')}</p>
          ) : null}
          {report.data?.truncated ? (
            <p className="text-[0.8125rem] text-muted-foreground">
              {t('reports.prompt.truncated')}
            </p>
          ) : null}
        </section>
        <section className="flex flex-col gap-2">
          <h3 className="text-sm font-medium">{t('inventory.counts.line.entries')}</h3>
          {(entries.data ?? []).length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {entries.isPending ? t('common.loading') : t('inventory.counts.line.noEntries')}
            </p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('inventory.date')}</TableHead>
                  <TableHead>{t('inventory.counts.sessions.counter')}</TableHead>
                  <TableHead className="text-right">{t('inventory.counts.line.entered')}</TableHead>
                  <TableHead className="text-right">{t('inventory.counts.line.base')}</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {(entries.data ?? []).map((entry) => (
                  <Fragment key={entry.id}>
                    <TableRow className={entry.voided ? 'opacity-60' : undefined}>
                      <TableCell className="font-mono">{time(entry.createdAt)}</TableCell>
                      <TableCell>{entry.userName}</TableCell>
                      <TableCell className={NUM}>
                        {`${formatQty(entry.enteredQty)} ${entry.unitName}`}
                      </TableCell>
                      <TableCell className={cn(NUM, entry.voided && 'line-through')}>
                        {formatQty(entry.qtyBase)}
                      </TableCell>
                      <TableCell>
                        {entry.correction ? (
                          <Badge variant="secondary" className="mr-1">
                            {t('inventory.counts.sheet.corrected')}
                          </Badge>
                        ) : null}
                        {entry.voided ? (
                          <Badge variant="outline">{t('inventory.counts.line.voided')}</Badge>
                        ) : entry.sent ? null : (
                          <Badge variant="warning">{t('inventory.counts.sessions.notSent')}</Badge>
                        )}
                        {entry.videoUrl ? (
                          <Button
                            variant="outline"
                            size="sm"
                            className="ml-1"
                            aria-expanded={playing === entry.id}
                            onClick={() => setPlaying(playing === entry.id ? null : entry.id)}
                          >
                            <Video />
                            {t('inventory.counts.line.video')}
                          </Button>
                        ) : null}
                      </TableCell>
                    </TableRow>
                    {entry.videoUrl && playing === entry.id ? (
                      <TableRow className="hover:bg-transparent">
                        <TableCell colSpan={5}>
                          <video
                            className="max-h-[60vh] w-full rounded-lg bg-black"
                            src={entry.videoUrl}
                            controls
                            autoPlay
                            muted
                            playsInline
                            aria-label={t('inventory.counts.line.videoPlay')}
                          />
                        </TableCell>
                      </TableRow>
                    ) : null}
                  </Fragment>
                ))}
              </TableBody>
            </Table>
          )}
        </section>
      </div>
      <DialogFooter>
        <Button variant="outline" asChild>
          <a href={printHref(true)} target="_blank" rel="noreferrer">
            <FileDown />
            {t('inventory.counts.sheet.pdf')}
          </a>
        </Button>
        <Button variant="outline" asChild>
          <a href={printHref(false)} target="_blank" rel="noreferrer">
            <Printer />
            {t('inventory.counts.sheet.print')}
          </a>
        </Button>
        <Button onClick={props.onClose}>{t('common.close')}</Button>
      </DialogFooter>
    </DialogContent>
  );
}
