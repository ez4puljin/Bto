import { Decimal } from '@tugeel/shared/money';
import { movedQty, movementByOrderer } from '@tugeel/shared/sales';
import { History, PencilLine, Printer } from 'lucide-react';
import { Fragment } from 'react';
import { useTranslation } from 'react-i18next';
import { useHasPermission } from '@/app/auth-context';
import { ProblemAlert } from '@/components/problem-alert';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { formatUbTime } from '@/lib/dayjs';
import { formatQty } from '@/lib/money';
import { usePrintFormat } from '@/lib/print-format';
import { problemFromError } from '@/lib/problem';
import { cn } from '@/lib/utils';
import { useSalesOrder } from './api';
import { inSheetOrder } from './batch-items';
import { useBatchSheetData } from './batch-sheet-data';
import { printLeftParts, printMovementPapers } from './print-jobs';
import type { TransferCell, TransferRow } from './transfer-board-api';
import { cellView, papersOf } from './transfer-rows';
import { type TransferPaper, usePrintPapers } from './transfer-papers-api';

interface GoodsRow {
  key: number;
  name: string;
  unit: string;
  ordered: Decimal;
  /** Null until the warehouse confirmed its count. */
  picked: Decimal | null;
}
/** The goods under the person who ordered them; null: one list of all of them. */
interface GoodsGroup {
  name: string | null;
  rows: GoodsRow[];
}

/**
 * A warehouse's part of a movement (ADR-0413): what it prepares, or what it sent and for whom — the
 * goods as its paper has them —, printed again on this PC, and the counts typed in for a warehouse
 * that has no phone at hand.
 */
export function TransferCellDialog({
  target,
  onClose,
  ...rest
}: {
  target: { row: TransferRow; cell: TransferCell } | null;
  /** The order's number, or the batch. */
  name: string;
  warehouseName: string;
  hallName: string | null;
  papers: readonly TransferPaper[];
  onEdit: () => void;
  /** What moved, who changed it and its counts put right (ADR-0432). */
  onDocument: () => void;
  onClose: () => void;
}) {
  return (
    <Dialog open={target !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
      {target ? <Body {...target} {...rest} /> : null}
    </Dialog>
  );
}

function Body({
  row,
  cell,
  name,
  warehouseName,
  hallName,
  papers,
  onEdit,
  onDocument,
}: {
  row: TransferRow;
  cell: TransferCell;
  name: string;
  warehouseName: string;
  hallName: string | null;
  papers: readonly TransferPaper[];
  onEdit: () => void;
  onDocument: () => void;
}) {
  const { t } = useTranslation();
  const picks = useHasPermission('sales.orders.pick');
  const corrects = useHasPermission('sales.transfers.correct');
  const [format] = usePrintFormat();
  const print = usePrintPapers(format);
  const { warehouseId } = cell;
  const { batchId } = row;
  const [first] = row.orders;
  const done = cell.status === 'DONE';
  const goods = useGoods(row, warehouseId, done);
  const { state } = cellView(row, cell, papers);
  const kind = done ? 'MOVEMENT' : 'PICK_LIST';
  const printHere = () => {
    if (!first) return;
    const own = papersOf(papers, row, warehouseId, kind);
    if (own.length > 0) {
      print.mutate(own);
    } else if (done) {
      const about = { warehouseId, warehouseName, hallName, urgent: row.urgent };
      const orderedByName = batchId === null ? first.createdByName : null;
      printMovementPapers([{ ...about, orderId: first.id, batchId, orderedByName }], format);
    } else if (batchId !== null) {
      const job = { sheet: 'BATCH', batchId, warehouseId: null, format } as const;
      printLeftParts(job, [{ warehouseId, orderIds: [] }]);
    } else {
      const job = {
        sheet: 'ORDERS',
        kind: 'PICK_LIST',
        orderIds: [first.id],
        reprint: false,
        format,
      } as const;
      printLeftParts(job, [{ warehouseId, orderIds: [first.id] }]);
    }
  };
  const people = cell.pickerNames.join(', ');
  return (
    <DialogContent
      size="lg"
      guard={false}
      className="flex max-h-[calc(100dvh-3rem)] flex-col"
      closeLabel={t('common.close')}
    >
      <DialogHeader>
        <DialogTitle>
          {t('sales.transferBoard.cell.title', { name, warehouse: warehouseName })}
        </DialogTitle>
        <DialogDescription>
          {[
            t(`sales.transferBoard.states.${state}`),
            done && cell.doneAt ? formatUbTime(cell.doneAt) : null,
            people
              ? t(done ? 'sales.transferBoard.cell.preparedBy' : 'sales.transferBoard.cell.by', {
                  names: people,
                })
              : null,
          ]
            .filter(Boolean)
            .join(' · ')}
        </DialogDescription>
      </DialogHeader>
      <ProblemAlert
        problem={problemFromError(goods.error) ?? problemFromError(print.error)}
        onRetry={goods.retry}
      />
      <div className="min-h-32 flex-1 overflow-y-auto rounded-md border border-border">
        {goods.groups === null ? (
          <p className="p-3 text-sm text-muted-foreground">
            {goods.error ? null : t('common.loading')}
          </p>
        ) : (
          <Goods groups={goods.groups} done={done} />
        )}
      </div>
      <DialogFooter>
        {picks && !done && row.closedAt === null ? (
          <Button variant="outline" onClick={onEdit}>
            <PencilLine />
            {t('sales.transferBoard.cell.edit')}
          </Button>
        ) : null}
        {done && cell.sent ? (
          <Button variant="outline" onClick={onDocument}>
            {corrects ? <PencilLine /> : <History />}
            {t(
              corrects
                ? 'sales.transferDocuments.editDocument'
                : 'sales.transferDocuments.openDocument',
            )}
          </Button>
        ) : null}
        {done && !cell.sent ? null : (
          <Button pending={print.isPending} onClick={printHere}>
            <Printer />
            {t(
              done
                ? 'sales.transferBoard.cell.printMovement'
                : 'sales.transferBoard.cell.printList',
            )}
          </Button>
        )}
      </DialogFooter>
    </DialogContent>
  );
}

/** The part's goods in the order of its paper; null while they are read. */
function useGoods(row: TransferRow, warehouseId: number, done: boolean) {
  const batch = useBatchSheetData(row.batchId, warehouseId);
  const orderId = row.batchId === null ? (row.orders[0]?.id ?? 0) : 0;
  const order = useSalesOrder(orderId, { enabled: orderId > 0 });
  if (row.batchId === null) {
    const lines = order.data?.lines.filter((line) => line.warehouseId === warehouseId);
    const groups: GoodsGroup[] | null = lines
      ? [
          {
            name: null,
            rows: lines.map((line) => ({
              key: line.id,
              name: line.productName,
              unit: line.baseUnitName,
              ordered: new Decimal(line.qtyBase),
              picked: done ? movedQty(line) : null,
            })),
          },
        ]
      : null;
    return { groups, error: order.error, retry: order.refetch };
  }
  const own = batch.ready
    ? batch.warehouses.find((entry) => entry.warehouseId === warehouseId)
    : undefined;
  const products = own
    ? inSheetOrder(own.products, (id) => batch.binCodeOf(warehouseId, id))
    : null;
  const groups: GoodsGroup[] | null =
    products === null
      ? null
      : done
        ? movementByOrderer(batch.batch?.orders ?? [], products).map((group) => ({
            name: group.name ?? '',
            rows: group.products.map((product) => ({
              key: product.productId,
              name: product.productName,
              unit: product.baseUnitName,
              ordered: product.ordered,
              picked: product.picked,
            })),
          }))
        : [
            {
              name: null,
              rows: products.map((product) => ({
                key: product.productId,
                name: product.productName,
                unit: product.baseUnitName,
                ordered: new Decimal(product.qtyBase),
                picked: null,
              })),
            },
          ];
  return { groups, error: batch.error, retry: batch.retry };
}

function Goods({ groups, done }: { groups: readonly GoodsGroup[]; done: boolean }) {
  const { t } = useTranslation();
  const columns = done ? 3 : 2;
  return (
    <table className="w-full text-sm">
      <thead className="sticky top-0 bg-muted text-xs text-muted-foreground">
        <tr>
          <th className="px-3 py-1.5 text-left font-medium">
            {t('sales.transferBoard.cell.product')}
          </th>
          <th className="px-3 py-1.5 text-right font-medium">
            {t('sales.transferBoard.cell.ordered')}
          </th>
          {done ? (
            <th className="px-3 py-1.5 text-right font-medium">
              {t('sales.transferBoard.cell.picked')}
            </th>
          ) : null}
        </tr>
      </thead>
      <tbody>
        {groups.map((group, index) => (
          <Fragment key={index}>
            {group.name === null ? null : (
              <tr>
                <th colSpan={columns} scope="rowgroup" className="bg-fill px-3 py-1.5 text-left">
                  {group.name || t('sales.movementPaper.nobody')}
                </th>
              </tr>
            )}
            {group.rows.map((row) => (
              <tr key={row.key} className="border-t border-border/60">
                <td className="px-3 py-1.5">{row.name}</td>
                <td className="px-3 py-1.5 text-right font-mono whitespace-nowrap">
                  {`${formatQty(row.ordered.toFixed())} ${row.unit}`}
                </td>
                {row.picked ? (
                  <td
                    className={cn(
                      'px-3 py-1.5 text-right font-mono font-semibold whitespace-nowrap',
                      row.picked.lt(row.ordered) && 'text-destructive',
                    )}
                  >
                    {`${formatQty(row.picked.toFixed())} ${row.unit}`}
                  </td>
                ) : null}
              </tr>
            ))}
          </Fragment>
        ))}
      </tbody>
    </table>
  );
}
