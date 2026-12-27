import {
  AlarmClock,
  ClipboardList,
  type LucideIcon,
  PackageCheck,
  PackageOpen,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ButtonRow, ChevronHead, EmptyState, ListTable, TruncateCell } from '@/components/list';
import { ProblemAlert } from '@/components/problem-alert';
import { Badge } from '@/components/ui/badge';
import { Card, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { PrinterHealthBadge } from '@/features/printing/printer-health';
import { useWarehousePrinterList } from '@/features/printing/printing-api';
import type { ColumnSpec } from '@/lib/column-layout';
import { formatUbMinute } from '@/lib/dayjs';
import { formatCount } from '@/lib/money';
import { problemFromError } from '@/lib/problem';
import { cn } from '@/lib/utils';
import {
  loadOf,
  OVERVIEW_COUNTS,
  type OverviewCount,
  type OverviewOrder,
  type OverviewPart,
  type OverviewPipeline,
  totalOf,
  useBoardOverview,
  waitOf,
  warehouseRows,
} from './board-overview-api';
import { promiseText } from './priority';
import { PriorityMenu, UrgentBadge } from './priority-menu';
import { TransferPapersSection } from './transfer-papers';

const TILES: Record<OverviewCount, { icon: LucideIcon; tone: string }> = {
  waiting: { icon: ClipboardList, tone: 'bg-warning-soft text-warning' },
  preparing: { icon: PackageOpen, tone: 'bg-info-soft text-link' },
  ready: { icon: PackageCheck, tone: 'bg-success-soft text-success' },
  late: { icon: AlarmClock, tone: 'bg-danger-soft text-destructive' },
};

/** In rem: 12 + 5 + 6.25 + 5 + 5.75 + 4 + 2.25 = 40.25; a tablet upright and half a 1920px window hold it. */
const BOARD_COLUMNS: readonly ColumnSpec[] = [
  { key: 'board', kind: 'text', min: 12 },
  { key: 'waiting', kind: 'count', width: 5 },
  { key: 'preparing', kind: 'count', width: 6.25 },
  { key: 'ready', kind: 'count', width: 5 },
  { key: 'late', kind: 'count', width: 5.75 },
  { key: 'total', kind: 'count', width: 4 },
  { key: 'chevron', kind: 'chevron' },
];

/** In rem: 9 + 10 + 5 + 5.75 + 7.5 + 2.25 = 39.5, inside an upright tablet's 41. */
const WAREHOUSE_COLUMNS: readonly ColumnSpec[] = [
  { key: 'warehouse', kind: 'text', weight: 2, min: 9 },
  { key: 'board', kind: 'text', weight: 3, min: 10 },
  { key: 'open', kind: 'count', width: 5 },
  { key: 'picking', kind: 'count', width: 5.75 },
  { key: 'oldest', kind: 'number', width: 7.5 },
  { key: 'chevron', kind: 'chevron' },
];

/** In rem: 9 + 9 + 9.5 + 5.5 + 5.5 = 38.5; the last contact joins them on a wider card. */
const PRINTER_COLUMNS: readonly ColumnSpec[] = [
  { key: 'warehouse', kind: 'text', weight: 2, min: 9 },
  { key: 'printer', kind: 'text', weight: 2, min: 9 },
  { key: 'health', kind: 'status', width: 9.5 },
  { key: 'seen', kind: 'datetime', width: 10, drop: 1 },
  { key: 'printed', kind: 'count', width: 6.5 },
  { key: 'failed', kind: 'count', width: 5.5 },
];

/** A number of a table's cell: nothing to do reads as a faint 0, a late one in red. */
function CountCell({ value, late }: { value: number; late?: boolean }) {
  return (
    <TableCell
      className={cn(
        'text-right',
        value === 0 ? 'text-muted-foreground/60' : 'font-medium',
        late && value > 0 && 'text-destructive',
      )}
    >
      {formatCount(value)}
    </TableCell>
  );
}

/**
 * «Бэлтгэлийн хяналт» (ADR-0388): what the warehouse lead and the accountant see first on the
 * boards' page — how many orders wait, are being prepared and stand ready on every board, which
 * warehouse's goods take the longest, whom to prepare first and which open work to look after.
 * Everything on it opens its board, a warehouse's row narrowed to that warehouse, an order in its
 * panel. Whether each warehouse's 80 mm printer answers stands above the lists in a line and below
 * them in full (ADR-0410).
 */
export function BoardOverview({
  onOpenBoard,
  onOpenOrder,
}: {
  onOpenBoard: (pipelineId: number, warehouseId?: number) => void;
  onOpenOrder: (order: Pick<OverviewOrder, 'id' | 'number' | 'pipelineId'>) => void;
}) {
  const { t } = useTranslation();
  const overview = useBoardOverview(true);
  const now = overview.dataUpdatedAt;
  const wait = (iso: string) => {
    const { unit, ...values } = waitOf(iso, now);
    return t(`sales.overview.wait.${unit}`, values);
  };
  if (overview.error && !overview.data) {
    return (
      <ProblemAlert
        problem={problemFromError(overview.error)}
        onRetry={() => void overview.refetch()}
      />
    );
  }
  if (!overview.data) return <OverviewSkeleton />;
  const { pipelines, next, watch } = overview.data;
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {OVERVIEW_COUNTS.map((count) => (
          <CountTile key={count} count={count} pipelines={pipelines} onOpenBoard={onOpenBoard} />
        ))}
      </div>
      <PrinterStrip />
      <TransferPapersSection onOpenOrder={onOpenOrder} />
      <div className="grid items-start gap-4 2xl:grid-cols-2">
        <Section title={t('sales.overview.boards')} hint={t('sales.overview.boardsHint')}>
          <ListTable columns={BOARD_COLUMNS} aria-label={t('sales.overview.boards')}>
            <TableHeader>
              <TableRow>
                <TableHead>{t('sales.overview.board')}</TableHead>
                {OVERVIEW_COUNTS.map((count) => (
                  <TableHead key={count} className="text-right">
                    {t(`sales.overview.short.${count}`)}
                  </TableHead>
                ))}
                <TableHead className="text-right">{t('sales.overview.total')}</TableHead>
                <ChevronHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {pipelines.map((pipeline) => (
                <ButtonRow key={pipeline.id} onOpen={() => onOpenBoard(pipeline.id)}>
                  <TruncateCell text={pipeline.name}>
                    <button
                      type="button"
                      className="block max-w-full truncate font-medium text-link hover:underline"
                      onClick={() => onOpenBoard(pipeline.id)}
                    >
                      {pipeline.name}
                    </button>
                  </TruncateCell>
                  {OVERVIEW_COUNTS.map((count) => (
                    <CountCell key={count} value={pipeline[count]} late={count === 'late'} />
                  ))}
                  <CountCell value={loadOf(pipeline)} />
                </ButtonRow>
              ))}
            </TableBody>
          </ListTable>
        </Section>
        <Section title={t('sales.overview.warehouses')} hint={t('sales.overview.warehousesHint')}>
          <WarehouseTable pipelines={pipelines} wait={wait} onOpenBoard={onOpenBoard} />
        </Section>
      </div>
      <div className="grid items-start gap-4 lg:grid-cols-2">
        <Section title={t('sales.overview.next')} hint={t('sales.overview.nextHint')}>
          <OrderRows
            orders={next}
            empty={t('sales.overview.nextEmpty')}
            wait={wait}
            onOpenOrder={onOpenOrder}
          />
        </Section>
        <Section title={t('sales.overview.watch')} hint={t('sales.overview.watchHint')}>
          <OrderRows
            orders={watch}
            empty={t('sales.overview.watchEmpty')}
            wait={wait}
            onOpenOrder={onOpenOrder}
          />
        </Section>
      </div>
      <PrinterSection />
    </div>
  );
}

/** The warehouses' printers at a glance, above the orders: the ones that need a hand say why. */
function PrinterStrip() {
  const { t } = useTranslation();
  const own = (useWarehousePrinterList().data ?? []).filter((row) => row.stationName !== null);
  if (own.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-[0.8125rem]">
      <span className="mr-0.5 text-muted-foreground">{t('sales.overview.printersNow')}</span>
      {own.map((row) => (
        <PrinterHealthBadge key={row.warehouseId} health={row.health}>
          {row.health === 'ok'
            ? row.warehouseName
            : t('sales.overview.printerIs', {
                warehouse: row.warehouseName,
                health: t(`printing.health.${row.health}`),
              })}
        </PrinterHealthBadge>
      ))}
    </div>
  );
}

/**
 * «Агуулахын 80 мм-ийн принтер» (ADR-0410): which printers take their warehouse's picking slips now,
 * what they printed today, and the warehouses that have none.
 */
function PrinterSection() {
  const { t } = useTranslation();
  const printers = useWarehousePrinterList();
  const all = printers.data ?? [];
  const own = all.filter((row) => row.stationName !== null);
  const without = all.filter((row) => row.stationName === null);
  // A printer of two warehouses is one printer.
  const bad = new Set(own.filter((row) => row.health !== 'ok').map((row) => row.stationName)).size;
  return (
    <Section
      title={t('sales.overview.printers')}
      hint={t('sales.overview.printersHint')}
      badge={
        own.length === 0 ? null : (
          <Badge variant={bad > 0 ? 'destructive' : 'success'}>
            {bad > 0
              ? t('sales.overview.printersBad', { count: bad })
              : t('sales.overview.printersOk')}
          </Badge>
        )
      }
    >
      {printers.error && !printers.data ? (
        <div className="p-4">
          <ProblemAlert
            problem={problemFromError(printers.error)}
            onRetry={() => void printers.refetch()}
          />
        </div>
      ) : printers.isPending ? (
        <div aria-hidden className="h-24 animate-pulse bg-fill" />
      ) : own.length === 0 ? (
        <EmptyState title={t('sales.overview.printersEmpty')} />
      ) : (
        <>
          <ListTable columns={PRINTER_COLUMNS} aria-label={t('sales.overview.printers')}>
            <TableHeader>
              <TableRow>
                <TableHead>{t('sales.overview.warehouse')}</TableHead>
                <TableHead>{t('sales.overview.printer')}</TableHead>
                <TableHead>{t('sales.overview.printerHealth')}</TableHead>
                <TableHead>{t('sales.overview.printerSeen')}</TableHead>
                <TableHead className="text-right">{t('sales.overview.printedToday')}</TableHead>
                <TableHead className="text-right">{t('sales.overview.failedToday')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {own.map((row) => (
                <TableRow key={row.warehouseId}>
                  <TruncateCell text={row.warehouseName} className="font-medium" />
                  <TruncateCell text={row.stationName ?? ''} />
                  <TableCell>
                    <PrinterHealthBadge health={row.health} />
                  </TableCell>
                  <TableCell className="font-mono">
                    {row.lastSeenAt ? formatUbMinute(row.lastSeenAt) : t('printing.none')}
                  </TableCell>
                  <CountCell value={row.printedToday} />
                  <CountCell value={row.failedToday} late />
                </TableRow>
              ))}
            </TableBody>
          </ListTable>
          {without.length > 0 ? (
            <p className="border-t border-border/80 px-4 py-2.5 text-xs text-muted-foreground">
              {t('sales.overview.printersMissing', {
                warehouses: without.map((row) => row.warehouseName).join(', '),
              })}
            </p>
          ) : null}
        </>
      )}
    </Section>
  );
}

/** One number over every board; it opens the board that holds the most of it. */
function CountTile({
  count,
  pipelines,
  onOpenBoard,
}: {
  count: OverviewCount;
  pipelines: readonly OverviewPipeline[];
  onOpenBoard: (pipelineId: number) => void;
}) {
  const { t } = useTranslation();
  const { icon: Icon, tone } = TILES[count];
  const { total, top } = totalOf(pipelines, count);
  const unconfirmed = pipelines.reduce((sum, pipeline) => sum + pipeline.unconfirmed, 0);
  return (
    <button
      type="button"
      disabled={top === null}
      className="flex min-w-0 flex-col gap-1 rounded-xl bg-card p-4 text-left shadow-card ring-1 ring-black/[0.06] transition-shadow enabled:hover:shadow-popover"
      onClick={() => {
        if (top) onOpenBoard(top.id);
      }}
    >
      <span className="flex items-center gap-2 text-[0.8125rem] font-medium">
        <span className={cn('grid size-7 shrink-0 place-items-center rounded-lg', tone)}>
          <Icon aria-hidden className="size-4" />
        </span>
        {t(`sales.overview.counts.${count}`)}
      </span>
      <span
        className={cn(
          'text-3xl font-semibold tracking-tight tabular-nums',
          count === 'late' && total > 0 && 'text-destructive',
        )}
      >
        {formatCount(total)}
      </span>
      <span className="text-xs text-muted-foreground">
        {top
          ? t('sales.overview.most', { board: top.name, count: top[count] })
          : t('sales.overview.none')}
      </span>
      {count === 'waiting' && unconfirmed > 0 ? (
        <span className="text-xs text-muted-foreground">
          {t('sales.overview.unconfirmed', { count: unconfirmed })}
        </span>
      ) : null}
    </button>
  );
}

function Section({
  title,
  hint,
  badge,
  children,
}: {
  title: string;
  hint: string;
  badge?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Card className="min-w-0 gap-3 pb-0">
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          {title}
          {badge}
        </CardTitle>
        <CardDescription>{hint}</CardDescription>
      </CardHeader>
      <div className="max-h-96 overflow-y-auto border-t border-border/80">{children}</div>
    </Card>
  );
}

function WarehouseTable({
  pipelines,
  wait,
  onOpenBoard,
}: {
  pipelines: readonly OverviewPipeline[];
  wait: (iso: string) => string;
  onOpenBoard: (pipelineId: number, warehouseId: number) => void;
}) {
  const { t } = useTranslation();
  const rows = warehouseRows(pipelines);
  if (rows.length === 0) return <EmptyState title={t('sales.overview.warehousesEmpty')} />;
  return (
    <ListTable columns={WAREHOUSE_COLUMNS} aria-label={t('sales.overview.warehouses')}>
      <TableHeader>
        <TableRow>
          <TableHead>{t('sales.overview.warehouse')}</TableHead>
          <TableHead>{t('sales.overview.board')}</TableHead>
          <TableHead className="text-right">{t('sales.overview.open')}</TableHead>
          <TableHead className="text-right">{t('sales.overview.picking')}</TableHead>
          <TableHead className="text-right">{t('sales.overview.oldest')}</TableHead>
          <ChevronHead />
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row) => {
          const open = () => onOpenBoard(row.pipeline.id, row.warehouseId);
          return (
            <ButtonRow key={`${row.pipeline.id}-${row.warehouseId}`} onOpen={open}>
              <TruncateCell text={row.warehouseName}>
                <button
                  type="button"
                  className="block max-w-full truncate font-medium text-link hover:underline"
                  onClick={open}
                >
                  {row.warehouseName}
                </button>
              </TruncateCell>
              <TruncateCell text={row.pipeline.name} />
              <CountCell value={row.open} />
              <CountCell value={row.picking} />
              <TableCell
                className={cn(
                  'text-right whitespace-nowrap',
                  row.late > 0 && 'font-medium text-destructive',
                )}
              >
                {wait(row.oldestAt)}
              </TableCell>
            </ButtonRow>
          );
        })}
      </TableBody>
    </ListTable>
  );
}

function OrderRows({
  orders,
  empty,
  wait,
  onOpenOrder,
}: {
  orders: readonly OverviewOrder[];
  empty: string;
  wait: (iso: string) => string;
  onOpenOrder: (order: OverviewOrder) => void;
}) {
  const { t } = useTranslation();
  if (orders.length === 0) return <EmptyState title={empty} />;
  return (
    <ul className="divide-y divide-border/80">
      {orders.map((order) => (
        <li key={order.id} className="flex items-start hover:bg-accent">
          <button
            type="button"
            className="flex min-w-0 flex-1 flex-col gap-1 py-2.5 pl-4 text-left focus-visible:bg-accent"
            onClick={() => onOpenOrder(order)}
          >
            <span className="flex w-full items-baseline justify-between gap-3">
              <span className="truncate text-sm font-medium" title={order.customerName}>
                {order.customerName}
              </span>
              <span
                className={cn(
                  'shrink-0 text-[0.8125rem] tabular-nums',
                  order.late ? 'font-medium text-destructive' : 'text-muted-foreground',
                )}
              >
                {wait(order.since)}
              </span>
            </span>
            <span className="flex w-full flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
              <UrgentBadge order={order} />
              <span className="font-mono">{order.number}</span>
              <span>
                {t('sales.overview.place', { board: order.pipelineName, stage: order.stageName })}
              </span>
              <span className={cn(order.late && 'text-destructive')}>
                {order.promisedAt === null
                  ? t('sales.overview.due', { date: order.deliveryDate })
                  : t('sales.priority.promisedAt', { at: promiseText(order.promisedAt) })}
              </span>
            </span>
            {order.parts.length > 0 ? (
              <span className="flex flex-wrap gap-1">
                {order.parts.map((part) => (
                  <PartBadge key={part.warehouseId} part={part} />
                ))}
              </span>
            ) : null}
          </button>
          <PriorityMenu order={order} title={order.number ?? String(order.id)} className="m-2" />
        </li>
      ))}
    </ul>
  );
}

const PART_TONES = { OPEN: 'outline', PICKING: 'warning', DONE: 'success' } as const;

/** A warehouse of an order: not begun, being picked by whom, or done. */
function PartBadge({ part }: { part: OverviewPart }) {
  const { t } = useTranslation();
  return (
    <Badge variant={PART_TONES[part.status]}>
      {t(`sales.overview.parts.${part.status}`, {
        warehouse: part.warehouseName,
        name: part.pickerName ?? '',
      })}
    </Badge>
  );
}

function OverviewSkeleton() {
  return (
    <div aria-hidden className="space-y-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {OVERVIEW_COUNTS.map((count) => (
          <div key={count} className="h-32 animate-pulse rounded-xl bg-fill" />
        ))}
      </div>
      <div className="h-80 animate-pulse rounded-xl bg-fill" />
    </div>
  );
}
