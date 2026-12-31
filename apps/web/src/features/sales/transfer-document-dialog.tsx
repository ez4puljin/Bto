import { Decimal } from '@tugeel/shared/money';
import { TRANSFER_CORRECTION_LIMITS } from '@tugeel/shared/sales';
import { History, PencilLine, Printer, RotateCcw } from 'lucide-react';
import { Fragment, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useHasPermission } from '@/app/auth-context';
import { SearchField } from '@/components/list';
import { ProblemAlert } from '@/components/problem-alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { useCorrectionDraft } from '@/features/inventory/correction-draft';
import { CorrectionHistoryList } from '@/features/inventory/correction-history';
import { CorrectionQty } from '@/features/inventory/correction-qty';
import {
  type TransferCorrectionDetail,
  usePostTransferDocument,
  useTransferDocument,
} from '@/features/inventory/transfer-corrections-api';
import { formatUbMinute } from '@/lib/dayjs';
import { formatQty } from '@/lib/money';
import { usePrintFormat } from '@/lib/print-format';
import { problemFromError } from '@/lib/problem';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import { cn } from '@/lib/utils';
import { randomUuid } from '@/lib/uuid';
import { printMovementPapers } from './print-jobs';
import type { TransferDocument, TransferDocuments } from './transfer-board-api';
import { hallNameOf, reprintsOf, warehouseNameOf } from './transfer-documents-rows';

/** From how many products on the document is looked through by name. */
const SEARCH_FROM = 12;

/**
 * A movement document of the days gone by (ADR-0432): what its warehouse sent and for whom, who
 * changed what since, printed again, and its counts put right in the document itself.
 */
export function TransferDocumentDialog({
  doc,
  onClose,
  ...rest
}: {
  doc: TransferDocument | null;
  /** The order's number, or the batch. */
  name: string;
  names: Pick<TransferDocuments, 'halls' | 'warehouses'>;
  onClose: () => void;
}) {
  return (
    <Dialog open={doc !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
      {doc ? <Body doc={doc} {...rest} /> : null}
    </Dialog>
  );
}

/** The document's lines: the products each of its orders has from the warehouse. */
function linesOf(orders: readonly TransferCorrectionDetail[], doc: TransferDocument) {
  return doc.orders.flatMap((order) => {
    const detail = orders.find((entry) => entry.orderId === order.id);
    return (detail?.transfers ?? [])
      .filter((transfer) => transfer.sourceWarehouseId === doc.warehouseId)
      .flatMap((transfer) =>
        transfer.lines.map((line) => ({ order, transferId: transfer.transferId, line })),
      );
  });
}

function Body({
  doc,
  name,
  names,
}: {
  doc: TransferDocument;
  name: string;
  names: Pick<TransferDocuments, 'halls' | 'warehouses'>;
}) {
  const { t } = useTranslation();
  const canEdit = useHasPermission('sales.transfers.correct');
  const [format] = usePrintFormat();
  const read = useTransferDocument(doc.orders.map((order) => order.id));
  const post = usePostTransferDocument();
  const action = useAction();
  const noteId = useId();
  const historyRef = useRef<HTMLElement>(null);
  const [editing, setEditing] = useState(false);
  const [note, setNote] = useState('');
  const [search, setSearch] = useState('');
  const [postKey, setPostKey] = useState(randomUuid);
  const orders = read.data ?? [];
  const { lines, setQty, step, reset } = useCorrectionDraft(
    linesOf(orders, doc),
    (row) => `${row.transferId}:${row.line.productId}`,
    (row) => row.line.qty,
  );
  const changed = lines.filter((line) => line.diff !== null);
  const invalid = lines.some((line) => !line.valid);
  const blocked = changed.some((line) => line.diff?.isNegative() && line.row.line.usedBy !== null);
  const ready = changed.length > 0 && !invalid && !blocked && note.trim() !== '';
  const needle = search.trim().toLowerCase();
  const shown = lines.filter(
    ({ row }) =>
      needle === '' ||
      row.line.name.toLowerCase().includes(needle) ||
      row.line.sku.toLowerCase().includes(needle),
  );
  const transferIds = new Set(lines.map(({ row }) => row.transferId));
  const history = orders
    .flatMap((order) => order.corrections)
    .filter((row) => transferIds.has(row.transferId))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const stop = () => {
    setEditing(false);
    setNote('');
    reset();
    action.clear();
  };
  const save = async () => {
    const ok = await action.run(() =>
      post.mutateAsync({
        key: postKey,
        body: {
          note: note.trim(),
          lines: changed.map(({ row, next }) => ({
            orderId: row.order.id,
            transferId: row.transferId,
            productId: row.line.productId,
            expectedQty: row.line.qty,
            qty: next?.toFixed() ?? row.line.qty,
          })),
        },
      }),
    );
    setPostKey(randomUuid());
    if (ok) {
      stop();
      toast.success(t('sales.transferDocuments.saved'));
    } else {
      // Someone else changed it meanwhile: the counts shown are the ones it holds now.
      void read.refetch();
    }
  };
  const hint = invalid
    ? t('transferCorrections.badQtyHint')
    : blocked
      ? t('transferCorrections.blockedHint')
      : changed.length === 0
        ? t('transferCorrections.nothingChanged')
        : note.trim() === ''
          ? t('sales.transferDocuments.noteRequired')
          : t('sales.transferDocuments.changed', { count: changed.length });

  return (
    <DialogContent
      size="xl"
      guard={editing}
      dirty={editing && (changed.length > 0 || invalid || note !== '')}
      className="flex h-[calc(100dvh-3rem)] max-h-[52rem] flex-col"
      closeLabel={t('common.close')}
    >
      <DialogHeader>
        <DialogTitle>
          {t('sales.transferBoard.cell.title', { name, warehouse: warehouseNameOf(names, doc) })}
        </DialogTitle>
        <DialogDescription>
          {[
            t('sales.transferDocuments.movedAt', { at: formatUbMinute(doc.movedAt) }),
            hallNameOf(names, doc),
          ]
            .filter(Boolean)
            .join(' · ')}
        </DialogDescription>
      </DialogHeader>
      <ProblemAlert
        problem={problemFromError(read.error) ?? action.problem}
        {...(read.error ? { onRetry: read.refetch } : {})}
      />
      {lines.length >= SEARCH_FROM || history.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2">
          {lines.length >= SEARCH_FROM ? (
            <SearchField
              value={search}
              placeholder={t('transferCorrections.searchProduct')}
              aria-label={t('transferCorrections.searchProduct')}
              onChange={(event) => setSearch(event.target.value)}
            />
          ) : null}
          {/* The history stands under the goods, out of sight on a long document. */}
          {!editing && history.length > 0 ? (
            <Button
              variant="outline"
              size="sm"
              onClick={() => historyRef.current?.scrollIntoView({ block: 'start' })}
            >
              <History />
              {t('sales.transferDocuments.history')}
              <Badge variant="warning">{history.length}</Badge>
            </Button>
          ) : null}
        </div>
      ) : null}
      <div className="min-h-32 flex-1 space-y-3 overflow-y-auto">
        <div className="rounded-md border border-border">
          {read.isPending ? (
            <p className="p-3 text-sm text-muted-foreground">{t('common.loading')}</p>
          ) : null}
          {read.data && shown.length === 0 ? (
            <p className="p-3 text-sm text-muted-foreground">{t('transferCorrections.noMatch')}</p>
          ) : null}
          {shown.length > 0 ? (
            <table className="w-full text-sm">
              <thead className="sticky top-0 z-10 bg-muted text-xs text-muted-foreground">
                <tr>
                  <th className="px-3 py-1.5 text-left font-medium">
                    {t('sales.transferBoard.cell.product')}
                  </th>
                  <th className="px-3 py-1.5 text-right font-medium">
                    {t('sales.transferBoard.cell.ordered')}
                  </th>
                  <th
                    className={cn(
                      'px-3 py-1.5 font-medium',
                      editing ? 'w-52 text-center' : 'text-right',
                    )}
                  >
                    {t('transferCorrections.fields.movedNow')}
                  </th>
                </tr>
              </thead>
              <tbody>
                {doc.orders.map((order) => {
                  const own = shown.filter(({ row }) => row.order.id === order.id);
                  if (own.length === 0) return null;
                  return (
                    <Fragment key={order.id}>
                      <tr>
                        <th colSpan={3} scope="rowgroup" className="bg-fill px-3 py-1.5 text-left">
                          {order.createdByName ?? t('sales.movementPaper.nobody')}
                          <span className="ml-2 font-mono text-xs font-normal text-muted-foreground">
                            {order.number}
                          </span>
                        </th>
                      </tr>
                      {own.map((entry) => {
                        const { line } = entry.row;
                        const short = new Decimal(line.qty).lt(line.orderedQty);
                        const edited = !new Decimal(line.movedQty).equals(line.qty);
                        return (
                          <tr
                            key={entry.key}
                            className={cn(
                              'border-t border-border/60',
                              entry.diff && 'bg-info-soft/50',
                            )}
                          >
                            <td className="px-3 py-1.5">
                              {line.name}
                              {editing && line.usedBy !== null ? (
                                <span className="block text-xs text-warning">
                                  {t('transferCorrections.usedBy', { document: line.usedBy })}
                                </span>
                              ) : null}
                            </td>
                            <td className="px-3 py-1.5 text-right font-mono whitespace-nowrap">
                              {`${formatQty(line.orderedQty)} ${line.unitName}`}
                            </td>
                            <td className="px-3 py-1.5 text-right whitespace-nowrap">
                              {editing ? (
                                <CorrectionQty
                                  line={entry}
                                  name={line.name}
                                  held={line.qty}
                                  onStep={(by) => step(entry, by)}
                                  onType={(value) => setQty(entry.key, value)}
                                />
                              ) : (
                                <span
                                  className={cn(
                                    'font-mono font-semibold',
                                    short && 'text-destructive',
                                  )}
                                >
                                  {`${formatQty(line.qty)} ${line.unitName}`}
                                </span>
                              )}
                              {entry.diff ? (
                                <span className="mt-0.5 flex items-center justify-center gap-1 text-xs text-muted-foreground">
                                  {t('transferCorrections.change', {
                                    before: formatQty(line.qty),
                                    after: formatQty(entry.next?.toFixed() ?? line.qty),
                                    unit: line.unitName,
                                  })}
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon-xs"
                                    className="touch:size-11"
                                    aria-label={t('transferCorrections.reset', { name: line.name })}
                                    title={t('transferCorrections.resetHint')}
                                    onClick={() => setQty(entry.key, undefined)}
                                  >
                                    <RotateCcw />
                                  </Button>
                                </span>
                              ) : !entry.valid ? (
                                <span className="block text-center text-xs text-destructive">
                                  {t('transferCorrections.badQty')}
                                </span>
                              ) : edited ? (
                                <span
                                  className={cn(
                                    'block text-xs text-muted-foreground',
                                    editing && 'text-center',
                                  )}
                                >
                                  {t('transferCorrections.originally', {
                                    qty: formatQty(line.movedQty),
                                  })}
                                </span>
                              ) : null}
                            </td>
                          </tr>
                        );
                      })}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          ) : null}
        </div>
        {!editing && history.length > 0 ? (
          <section ref={historyRef} aria-label={t('sales.transferDocuments.history')}>
            <h3 className="mb-2 text-sm font-semibold">{t('sales.transferDocuments.history')}</h3>
            <CorrectionHistoryList rows={history} />
          </section>
        ) : null}
      </div>
      {editing ? (
        <div className="flex flex-col gap-1 text-sm">
          <label htmlFor={noteId} className="font-medium">
            {t('transferCorrections.note')}{' '}
            <span className="font-normal text-muted-foreground">
              {t('transferCorrections.noteMust')}
            </span>
          </label>
          <Input
            id={noteId}
            maxLength={TRANSFER_CORRECTION_LIMITS.maxNote}
            value={note}
            placeholder={t('transferCorrections.noteHint')}
            onChange={(event) => setNote(event.target.value)}
          />
          <p
            className={cn(
              'text-xs',
              invalid || blocked ? 'text-destructive' : 'text-muted-foreground',
            )}
          >
            {hint}
          </p>
        </div>
      ) : null}
      <DialogFooter>
        {editing ? (
          <>
            <Button variant="outline" disabled={post.isPending} onClick={stop}>
              {t('sales.transferDocuments.stop')}
            </Button>
            <Button disabled={!ready} pending={post.isPending} onClick={() => void save()}>
              {t('sales.transferDocuments.save')}
            </Button>
          </>
        ) : (
          <>
            {canEdit && lines.length > 0 ? (
              <Button variant="outline" onClick={() => setEditing(true)}>
                <PencilLine />
                {t('sales.transferDocuments.edit')}
              </Button>
            ) : null}
            <Button onClick={() => printMovementPapers(reprintsOf(names, [doc]), format)}>
              <Printer />
              {t('sales.transferDocuments.reprint')}
            </Button>
          </>
        )}
      </DialogFooter>
    </DialogContent>
  );
}
