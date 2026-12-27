import { Printer, Unlink, X } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ConfirmDialog } from '@/components/confirm-dialog';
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
import { usePrintFormat } from '@/lib/print-format';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import { useBatchMutations } from './batches-api';
import { printBatchSheets } from './print-jobs';
import type { TransferRow } from './transfer-board-api';

/**
 * The orders of a batch on the transfer table (ADR-0413): each opens its own panel, or leaves the
 * batch; every warehouse's pick list again; the batch dissolved.
 */
export function TransferBatchDialog({
  row,
  onOpenOrder,
  onClose,
}: {
  row: TransferRow | null;
  onOpenOrder: (id: number) => void;
  onClose: () => void;
}) {
  return (
    <Dialog open={row !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
      {row?.batchId ? (
        <Body row={row} batchId={row.batchId} onOpenOrder={onOpenOrder} onClose={onClose} />
      ) : null}
    </Dialog>
  );
}

function Body({
  row,
  batchId,
  onOpenOrder,
  onClose,
}: {
  row: TransferRow;
  batchId: number;
  onOpenOrder: (id: number) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [format] = usePrintFormat();
  const mutations = useBatchMutations();
  const action = useAction();
  const [dissolving, setDissolving] = useState(false);
  // Goods that left a warehouse are on the batch's document: it is not taken apart any more.
  const editable = row.canMove && row.cells.every((cell) => cell.status !== 'DONE');
  const remove = (orderId: number) =>
    void action.run(async () => {
      await mutations.remove.mutateAsync({ id: batchId, orderId });
      toast.success(t('sales.batch.removed'));
    });
  const dissolve = () =>
    void action.run(async () => {
      await mutations.dissolve.mutateAsync(batchId);
      toast.success(t('sales.batch.dissolved'));
      onClose();
    });
  return (
    <DialogContent
      guard={false}
      className="flex max-h-[calc(100dvh-3rem)] flex-col"
      closeLabel={t('common.close')}
    >
      <DialogHeader>
        <DialogTitle>{t('sales.batch.title', { id: batchId })}</DialogTitle>
        <DialogDescription>{t('sales.transferBoard.batch.description')}</DialogDescription>
      </DialogHeader>
      <ProblemAlert problem={dissolving ? null : action.problem} />
      <ul className="min-h-0 flex-1 divide-y divide-border/60 overflow-y-auto rounded-md border border-border">
        {row.orders.map((order) => {
          const number = order.number ?? String(order.id);
          return (
            <li key={order.id} className="flex items-center gap-2 px-3 py-1.5 text-sm">
              <button
                type="button"
                className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 text-left hover:underline touch:min-h-11 touch:items-center"
                onClick={() => onOpenOrder(order.id)}
              >
                <span className="font-medium">
                  {order.createdByName ?? t('sales.movementPaper.nobody')}
                </span>
                <span className="font-mono text-link">{number}</span>
              </button>
              {editable ? (
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label={`${t('sales.batch.remove')}: ${number}`}
                  title={t('sales.batch.remove')}
                  disabled={mutations.remove.isPending}
                  onClick={() => remove(order.id)}
                >
                  <X />
                </Button>
              ) : null}
            </li>
          );
        })}
      </ul>
      <DialogFooter>
        {editable ? (
          <Button
            variant="outline"
            onClick={() => {
              action.clear();
              setDissolving(true);
            }}
          >
            <Unlink />
            {t('sales.batch.dissolve')}
          </Button>
        ) : null}
        {row.closedAt === null ? (
          <Button onClick={() => printBatchSheets(batchId, format)}>
            <Printer />
            {t('sales.transferBoard.batch.printAll')}
          </Button>
        ) : null}
      </DialogFooter>
      <ConfirmDialog
        open={dissolving}
        title={t('sales.batch.dissolveTitle', { id: batchId })}
        description={t('sales.batch.dissolveDescription')}
        confirmLabel={t('sales.batch.dissolve')}
        pending={mutations.dissolve.isPending}
        problem={action.problem}
        onConfirm={dissolve}
        onClose={() => setDissolving(false)}
      />
    </DialogContent>
  );
}
