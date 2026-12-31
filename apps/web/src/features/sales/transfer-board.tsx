import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Layers,
  PackageCheck,
  Printer,
} from 'lucide-react';
import { memo, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useHasPermission } from '@/app/auth-context';
import { EmptyState, ListCard } from '@/components/list';
import { ProblemAlert } from '@/components/problem-alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { PrinterHealthBadge } from '@/features/printing/printer-health';
import { useWarehousePrinterList, type WarehousePrinter } from '@/features/printing/printing-api';
import { formatUbTime } from '@/lib/dayjs';
import { useStableActions } from '@/lib/use-stable-actions';
import { usePrintFormat } from '@/lib/print-format';
import { problemFromError } from '@/lib/problem';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import { cn } from '@/lib/utils';
import { randomUuid } from '@/lib/uuid';
import { BatchEditDialog } from './batch-edit-dialog';
import { useBatchMutations } from './batches-api';
import type { PanelTab } from './order-panel-tabs';
import { useCardMoves } from './pipelines-api';
import { promiseText } from './priority';
import { TransferBatchDialog } from './transfer-batch-dialog';
import type {
  TransferBoardData,
  TransferCell,
  TransferDocument,
  TransferRow,
} from './transfer-board-api';
import { TransferCellDialog } from './transfer-cell-dialog';
import { TransferDocumentDialog } from './transfer-document-dialog';
import {
  type CellState,
  cellView,
  columnsOf,
  narrowBoard,
  type TransferFilters,
  waitsForPaper,
  type TransferWindow,
} from './transfer-rows';
import { TransferWaitingPanel } from './transfer-waiting';
import { type TransferPaper, usePrintPapers, useTransferPapers } from './transfer-papers-api';

const STATE_LOOK: Record<CellState, { cell: string; dot: string; text: string }> = {
  NOT_STARTED: { cell: '', dot: 'bg-muted-foreground/40', text: 'text-muted-foreground' },
  PRINTING: { cell: '', dot: 'bg-muted-foreground/40', text: 'text-muted-foreground' },
  NOT_PRINTED: { cell: 'bg-danger-soft', dot: 'bg-destructive', text: 'text-destructive' },
  PRINTED: { cell: 'bg-info-soft', dot: 'bg-primary', text: 'text-link' },
  PICKING: { cell: 'bg-warning-soft', dot: 'bg-warning', text: 'text-warning' },
  MOVED: { cell: 'bg-success-soft', dot: 'bg-success', text: 'text-success' },
  EMPTY: { cell: 'bg-fill', dot: 'bg-muted-foreground/40', text: 'text-muted-foreground' },
};

/** The names of a row's people: the first two, and how many more. */
function peopleOf(row: TransferRow) {
  const names = [...new Set(row.orders.flatMap((order) => order.createdByName ?? []))];
  return { names: names.slice(0, 2).join(', '), more: Math.max(0, names.length - 2) };
}

/**
 * «Заалны хөдөлгөөн» as one table (ADR-0413, owner 2026-12-28: a board where a person moves orders by
 * hand is hardly of use), in two windows: the main load and the urgent orders. A row is an urgent order or a batch, a column a warehouse; the cell says how
 * that warehouse stands, and nothing is dragged: a movement goes on with its papers and its
 * warehouses' counts and leaves the table when the last of them is done. Beside it the main load
 * waits to be sent with one press.
 */
const NO_PAPERS: readonly TransferPaper[] = [];

export function TransferBoard({
  window,
  board,
  filters,
  onOpenOrder,
  onClear,
}: {
  /** Which of the two windows it is: the main load, or the urgent orders. */
  window: TransferWindow;
  /** What stands in it (`inWindow`). */
  board: TransferBoardData;
  filters: TransferFilters;
  onOpenOrder: (id: number, around: readonly number[], section?: PanelTab) => void;
  onClear?: (() => void) | undefined;
}) {
  const { t } = useTranslation();
  const oversees = useHasPermission('sales.boards.overview');
  const papers = useTransferPapers({ enabled: oversees }).data ?? NO_PAPERS;
  const printers = useWarehousePrinterList({ enabled: oversees }).data ?? [];
  const [format] = usePrintFormat();
  const print = usePrintPapers(format);
  // What was unticked, kept while the other window is looked at: it must not go by mistake.
  const [left, setLeft] = useState<ReadonlySet<number>>(new Set());
  const [showsDone, setShowsDone] = useState(false);
  const [cell, setCell] = useState<{ key: string; warehouseId: number } | null>(null);
  const [batch, setBatch] = useState<string | null>(null);
  const [opened, setOpened] = useState<{ doc: TransferDocument; name: string } | null>(null);
  const [editing, setEditing] = useState<{ batchId: number; warehouseId: number } | null>(null);
  const { hall, author, q } = filters;
  const shown = useMemo(() => narrowBoard(board, { hall, author, q }), [board, hall, author, q]);
  const rows = useMemo(
    () => [
      ...shown.open,
      ...shown.doneToday.filter((row) => showsDone || waitsForPaper(row, papers)),
    ],
    [shown, showsDone, papers],
  );
  const columns = useMemo(() => columnsOf(board, rows), [board, rows]);
  const halls = new Map(board.halls.map((hall) => [hall.pipelineId, hall.name]));
  const hallOf = (row: TransferRow) =>
    filters.hall === null && board.halls.length > 1 ? (halls.get(row.pipelineId) ?? null) : null;
  const around = [
    ...shown.waiting.map((order) => order.orderId),
    ...rows.flatMap((row) => row.orders.map((order) => order.id)),
  ];
  const open = (id: number, section?: PanelTab) => onOpenOrder(id, around, section);
  const titleOf = (row: TransferRow) => nameOf(row) ?? t('sales.batch.title', { id: row.batchId });
  const actions = useStableActions({
    open: (row: TransferRow) => {
      if (row.batchId !== null) setBatch(keyOf(row));
      else if (row.orders[0]) open(row.orders[0].id);
    },
    cell: (row: TransferRow, warehouseId: number) => setCell({ key: keyOf(row), warehouseId }),
  });
  // The row as it is now: the dialog follows the warehouse while it stands open.
  const every = [...board.open, ...board.doneToday];
  const chosen = cell && every.find((row) => keyOf(row) === cell.key);
  const chosenCell = chosen?.cells.find((entry) => entry.warehouseId === cell?.warehouseId);
  const chosenBatch = batch === null ? undefined : every.find((row) => keyOf(row) === batch);
  const narrowed = filters.author !== undefined || filters.q.trim() !== '';

  return (
    <div className="@container">
      <ProblemAlert problem={problemFromError(print.error)} />
      <div className="flex flex-col gap-3 @5xl:flex-row @5xl:items-start">
        {/* An urgent order goes to the warehouses as it is sent: there is seldom one to send. */}
        {window === 'LOAD' || shown.waiting.length > 0 ? (
          <TransferWaitingPanel
            className="@5xl:w-76 @5xl:shrink-0"
            window={window}
            left={left}
            onLeft={setLeft}
            waiting={shown.waiting}
            halls={board.halls}
            hallOf={(pipelineId) =>
              filters.hall === null && board.halls.length > 1
                ? (halls.get(pipelineId) ?? null)
                : null
            }
            printers={printers}
            oversees={oversees}
            onOpen={open}
          />
        ) : null}
        <div className="min-w-0 flex-1 space-y-2">
          <ListCard>
            {rows.length === 0 ? (
              <EmptyState
                title={t(
                  narrowed
                    ? 'sales.transferBoard.nothingFound'
                    : (`sales.transferBoard.empty.${window}` as const),
                )}
                {...(narrowed && onClear ? { onClearFilters: onClear } : {})}
              />
            ) : (
              <div className="overflow-x-auto [scrollbar-width:thin]">
                <table
                  className="w-full table-fixed border-separate border-spacing-0 text-sm"
                  aria-label={t(`sales.transferBoard.windows.${window}`)}
                  style={{ minWidth: `${12 + columns.length * 8.5}rem` }}
                >
                  <colgroup>
                    <col className="w-48" />
                    {columns.map((warehouse) => (
                      <col key={warehouse.id} />
                    ))}
                  </colgroup>
                  <thead>
                    <tr className="text-left text-xs text-muted-foreground">
                      <th className="sticky left-0 z-10 border-b border-border bg-card px-3 py-2 font-medium">
                        {t(`sales.transferBoard.column.${window}`)}
                      </th>
                      {columns.map((warehouse) => (
                        <th
                          key={warehouse.id}
                          className="border-b border-border px-2 py-2 align-bottom font-medium"
                        >
                          <WarehouseHead
                            name={warehouse.name}
                            printer={printers.find((entry) => entry.warehouseId === warehouse.id)}
                            waiting={rows.flatMap((row) =>
                              row.cells
                                .filter((entry) => entry.warehouseId === warehouse.id)
                                .flatMap((entry) => cellView(row, entry, papers).waiting),
                            )}
                            busy={print.isPending}
                            onPrint={print.mutate}
                          />
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((row) => (
                      <Row
                        key={keyOf(row)}
                        row={row}
                        columns={columns}
                        papers={papers}
                        hall={hallOf(row)}
                        busy={print.isPending}
                        onPrint={print.mutate}
                        actions={actions}
                      />
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </ListCard>
          {shown.doneToday.length > 0 ? (
            <Button
              variant="ghost"
              size="sm"
              aria-expanded={showsDone}
              onClick={() => setShowsDone(!showsDone)}
            >
              {showsDone ? <ChevronDown /> : <ChevronRight />}
              {t('sales.transferBoard.doneToday', { count: shown.doneToday.length })}
            </Button>
          ) : null}
        </div>
      </div>
      <TransferCellDialog
        target={chosen && chosenCell ? { row: chosen, cell: chosenCell } : null}
        name={chosen ? titleOf(chosen) : ''}
        warehouseName={board.warehouses.find((entry) => entry.id === cell?.warehouseId)?.name ?? ''}
        hallName={chosen ? (halls.get(chosen.pipelineId) ?? null) : null}
        papers={papers}
        onEdit={() => {
          if (!chosen || !cell) return;
          setCell(null);
          if (chosen.batchId !== null) {
            setEditing({ batchId: chosen.batchId, warehouseId: cell.warehouseId });
          } else if (chosen.orders[0]) open(chosen.orders[0].id, 'products');
        }}
        onDocument={() => {
          if (!chosen || !chosenCell) return;
          setCell(null);
          setOpened({ doc: documentOf(chosen, chosenCell), name: titleOf(chosen) });
        }}
        onClose={() => setCell(null)}
      />
      <TransferDocumentDialog
        doc={opened?.doc ?? null}
        name={opened?.name ?? ''}
        names={board}
        onClose={() => setOpened(null)}
      />
      <TransferBatchDialog
        row={chosenBatch ?? null}
        onOpenOrder={(id) => {
          setBatch(null);
          open(id);
        }}
        onClose={() => setBatch(null)}
      />
      <BatchEditDialog
        id={editing?.batchId ?? null}
        warehouseId={editing?.warehouseId ?? null}
        kind="TRANSFER"
        onClose={() => setEditing(null)}
      />
    </div>
  );
}

/** A batch keeps its row; an order taken out of it by hand has its own. */
const keyOf = (row: TransferRow) =>
  `${row.batchId === null ? `order-${row.orders[0]?.id ?? 0}` : `batch-${row.batchId}`}-${row.closedAt === null ? 'open' : 'done'}`;

/** The order's number; null for a batch. */
const nameOf = (row: TransferRow) =>
  row.batchId === null ? (row.orders[0]?.number ?? String(row.orders[0]?.id ?? '')) : null;

/** A warehouse's part that has moved, as the document it is (ADR-0432). */
const documentOf = (row: TransferRow, cell: TransferCell): TransferDocument => ({
  batchId: row.batchId,
  pipelineId: row.pipelineId,
  warehouseId: cell.warehouseId,
  urgent: row.urgent,
  movedAt: cell.doneAt ?? row.closedAt ?? row.since,
  orders: row.orders,
  products: cell.products,
  editedAt: null,
});

/** A warehouse, its printer, and at one press everything that printer did not print. */
function WarehouseHead({
  name,
  printer,
  waiting,
  busy,
  onPrint,
}: {
  name: string;
  printer: WarehousePrinter | undefined;
  waiting: readonly TransferPaper[];
  busy: boolean;
  onPrint: (papers: readonly TransferPaper[]) => void;
}) {
  const { t } = useTranslation();
  return (
    <span className="flex flex-col items-start gap-1">
      <span className="text-[0.8125rem] font-semibold text-foreground">{name}</span>
      {printer ? <PrinterHealthBadge health={printer.health} /> : null}
      {waiting.length > 1 ? (
        <Button
          size="sm"
          variant="outline"
          className="h-auto min-h-8 py-1 text-left whitespace-normal touch:min-h-11"
          disabled={busy}
          aria-label={t('sales.papers.printWarehouse', {
            warehouse: name,
            count: waiting.length,
          })}
          onClick={() => onPrint(waiting)}
        >
          <Printer />
          {t('sales.transferBoard.printColumn', { count: waiting.length })}
        </Button>
      ) : null}
    </span>
  );
}

/** What a row lets its reader do. */
interface RowActions {
  open: (row: TransferRow) => void;
  cell: (row: TransferRow, warehouseId: number) => void;
}

/** Drawn again only when its own movement, the columns or the papers change (docs/ui.md). */
const Row = memo(function Row({
  row,
  columns,
  papers,
  hall,
  busy,
  onPrint,
  actions,
}: {
  row: TransferRow;
  columns: readonly { id: number; name: string }[];
  papers: readonly TransferPaper[];
  /** Named when the table holds several. */
  hall: string | null;
  /** Papers are on their way to this PC's printer. */
  busy: boolean;
  onPrint: (papers: readonly TransferPaper[]) => void;
  actions: RowActions;
}) {
  const { t } = useTranslation();
  const name = nameOf(row) ?? t('sales.batch.title', { id: row.batchId });
  const people = peopleOf(row);
  return (
    <tr>
      <th
        scope="row"
        className={cn(
          'sticky left-0 z-10 border-b border-border/70 bg-card px-3 py-2 text-left align-top font-normal',
          row.urgent && row.closedAt === null && 'shadow-[inset_3px_0_0_var(--color-destructive)]',
        )}
      >
        <button
          type="button"
          className="flex max-w-full items-center gap-1.5 text-left font-semibold text-link hover:underline touch:min-h-11"
          aria-label={t('sales.transferBoard.openRow', { name })}
          onClick={() => actions.open(row)}
        >
          {row.batchId === null ? null : <Layers className="size-4 shrink-0" aria-hidden />}
          <span className={cn('break-all', row.batchId === null && 'font-mono')}>{name}</span>
        </button>
        <div className="mt-0.5 flex flex-wrap items-center gap-1 empty:hidden">
          {row.urgent ? <Badge variant="destructive">{t('sales.priority.urgent')}</Badge> : null}
          {row.promisedAt && row.closedAt === null ? (
            <Badge variant={row.late ? 'destructive' : 'warning'}>
              {t('sales.transferBoard.promised', { at: promiseText(row.promisedAt) })}
            </Badge>
          ) : row.late ? (
            <Badge variant="warning">{t('sales.overview.counts.late')}</Badge>
          ) : null}
        </div>
        <p className="text-xs text-foreground">
          {people.more > 0
            ? t('sales.transferBoard.more', { names: people.names, count: people.more })
            : people.names || t('sales.movementPaper.nobody')}
        </p>
        <p className="text-xs text-muted-foreground">
          {[
            hall,
            row.batchId === null ? null : t('sales.batch.orders', { count: row.orders.length }),
            t('sales.transferBoard.since', { at: promiseText(row.since) }),
          ]
            .filter(Boolean)
            .join(' · ')}
        </p>
        <FinishButton row={row} name={name} />
      </th>
      {columns.map((warehouse) => {
        const cell = row.cells.find((entry) => entry.warehouseId === warehouse.id);
        return (
          <td key={warehouse.id} className="border-b border-border/70 p-1 align-top">
            {cell ? (
              <Cell
                row={row}
                cell={cell}
                name={name}
                warehouseName={warehouse.name}
                papers={papers}
                busy={busy}
                onPrint={onPrint}
                onOpen={() => actions.cell(row, warehouse.id)}
              />
            ) : (
              <span
                className="block px-2 py-2 text-muted-foreground/60"
                title={t('sales.transferBoard.noPart')}
              >
                {t('common.none')}
              </span>
            )}
          </td>
        );
      })}
    </tr>
  );
});

function Cell({
  row,
  cell,
  name,
  warehouseName,
  papers,
  busy,
  onPrint,
  onOpen,
}: {
  row: TransferRow;
  cell: TransferCell;
  name: string;
  warehouseName: string;
  papers: readonly TransferPaper[];
  busy: boolean;
  onPrint: (papers: readonly TransferPaper[]) => void;
  onOpen: () => void;
}) {
  const { t } = useTranslation();
  const { state, waiting } = cellView(row, cell, papers);
  const look = STATE_LOOK[state];
  const label = t(`sales.transferBoard.states.${state}`);
  const reason = waiting[0] ? t(`sales.papers.states.${waiting[0].state}`) : null;
  return (
    <div className={cn('flex min-h-16 flex-col rounded-lg', look.cell)}>
      <button
        type="button"
        className="flex flex-1 flex-col items-start gap-0.5 rounded-lg px-2 py-1.5 text-left outline-none hover:bg-black/[0.03] focus-visible:ring-2 focus-visible:ring-ring"
        aria-label={t('sales.transferBoard.openCell', {
          name,
          warehouse: warehouseName,
          state: label,
        })}
        onClick={onOpen}
      >
        <span className={cn('flex items-start gap-1.5 text-[0.8125rem] font-semibold', look.text)}>
          {state === 'MOVED' ? (
            <PackageCheck className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          ) : (
            <span className={cn('mt-1.5 size-2 shrink-0 rounded-full', look.dot)} aria-hidden />
          )}
          {label}
        </span>
        <span className="text-xs text-muted-foreground">
          {[
            cell.status === 'DONE' && cell.doneAt ? formatUbTime(cell.doneAt) : null,
            cell.status === 'PICKING' && cell.pickerNames.length > 0
              ? cell.pickerNames.join(', ')
              : null,
            t('sales.transferBoard.products', { count: cell.products }),
          ]
            .filter(Boolean)
            .join(' · ')}
        </span>
        {cell.short > 0 ? (
          <span className="text-xs font-medium text-destructive">
            {t('sales.transferBoard.short', { count: cell.short })}
          </span>
        ) : null}
        {reason ? (
          <span className="flex items-start gap-1 text-xs font-medium text-destructive">
            <AlertTriangle className="mt-0.5 size-3 shrink-0" aria-hidden />
            {cell.status === 'DONE' ? t('sales.transferBoard.documentWaits') : reason}
          </span>
        ) : null}
      </button>
      {waiting.length > 0 ? (
        <Button
          size="sm"
          variant="outline"
          className="m-1 self-start"
          disabled={busy}
          aria-label={t('sales.transferBoard.printHereLabel', { name, warehouse: warehouseName })}
          onClick={() => onPrint(waiting)}
        >
          <Printer />
          {t('sales.transferBoard.printHere')}
        </Button>
      ) : null}
    </div>
  );
}

/** A movement that was ready before it ended by itself (ADR-0413): one press ends it. */
function FinishButton({ row, name }: { row: TransferRow; name: string }) {
  const { t } = useTranslation();
  const moves = useCardMoves();
  const batches = useBatchMutations();
  const action = useAction();
  const [busy, setBusy] = useState(false);
  const [key] = useState(randomUuid);
  const { finishStageId, batchId } = row;
  const [first] = row.orders;
  if (finishStageId === null || !first) return null;
  const finish = async () => {
    setBusy(true);
    await action.run(async () => {
      if (batchId === null) {
        await moves.send({ orderId: first.id, stageId: finishStageId });
        await moves.refresh();
      } else await batches.move.mutateAsync({ id: batchId, stageId: finishStageId, key });
      toast.success(t('sales.transferBoard.finished'));
    });
    setBusy(false);
  };
  return (
    <div className="mt-1">
      <Button
        size="sm"
        variant="outline"
        pending={busy}
        aria-label={`${t('sales.transferBoard.finish')}: ${name}`}
        onClick={() => void finish()}
      >
        {t('sales.transferBoard.finish')}
      </Button>
      <ProblemAlert problem={action.problem} />
    </div>
  );
}
