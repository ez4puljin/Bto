import { Archive, ArchiveRestore, ArrowRightLeft, Plus, Truck } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams, useSearchParams } from 'react-router';
import { ConfirmDialog } from '@/components/confirm-dialog';
import {
  ChevronHead,
  EmptyState,
  LinkRow,
  ListCard,
  ListTable,
  TruncateCell,
} from '@/components/list';
import { PageHeader } from '@/components/page-header';
import { ProblemAlert } from '@/components/problem-alert';
import { FactChips } from '@/components/record-sheet';
import { SelectionBar } from '@/components/selection-bar';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import type { ColumnSpec } from '@/lib/column-layout';
import { formatUbMinute } from '@/lib/dayjs';
import { formatCount, formatQty, formatTugrik } from '@/lib/money';
import { problemFromError } from '@/lib/problem';
import { hrefWithParam, useSetParam } from '@/lib/search-params';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import { BatchStatusBadge } from './receiving-days';
import { MoveNotesDialog, NewNoteDialog, TickCell, TickHead } from './receiving-moves';
import { shownNotes, useNoteLabel, useTicks } from './receiving-notes';
import { PriceReviewCell } from './receiving-price-review';
import { DayStaffSection } from './receiving-staff';
import { ReceivingPanel } from './receivings-page';
import {
  type StoreReceivingBatchSupplier,
  useReceivingPriceReviews,
  useStoreReceivingBatch,
  useStoreReceivingBatchMutations,
  useStoreReceivingContext,
} from './receivings-api';

const SUPPLIER_BADGE: Record<
  StoreReceivingBatchSupplier['status'],
  'warning' | 'success' | 'outline'
> = {
  OPEN: 'warning',
  SUBMITTED: 'warning',
  APPROVED: 'success',
  CANCELLED: 'outline',
};

/** The suppliers' columns; what no supplier of the day has yet (fixes, receipts) takes no room. */
function supplierColumns(has: {
  ticks: boolean;
  corrections: boolean;
  receipts: boolean;
  review: boolean;
}): ColumnSpec[] {
  const columns: (ColumnSpec | false)[] = [
    has.ticks && { key: 'tick', kind: 'check' },
    { key: 'supplier', kind: 'text', weight: 3, min: 12 },
    { key: 'lines', kind: 'count', width: 5 },
    { key: 'qty', kind: 'qty', width: 7, drop: 2 },
    { key: 'total', kind: 'money' },
    { key: 'enteredBy', kind: 'text', weight: 2, min: 10, drop: 1 },
    has.corrections && { key: 'corrections', kind: 'count', width: 5, drop: 1 },
    has.receipts && { key: 'receipt', kind: 'number', drop: 2 },
    has.review && { key: 'review', kind: 'text', weight: 2, min: 10, drop: 3 },
    { key: 'status', kind: 'status', width: 8 },
    { key: 'chevron', kind: 'chevron' },
  ];
  return columns.filter((column) => column !== false);
}

/** How many of the day's suppliers are matched, with a bar that fills. */
function MatchedProgress(props: { matched: number; total: number }) {
  const { t } = useTranslation();
  const share = props.total === 0 ? 0 : (props.matched / props.total) * 100;
  return (
    <span className="flex items-center gap-2">
      {t('pos.receivingDays.matchedOf', props)}
      <span aria-hidden className="h-1.5 w-20 overflow-hidden rounded-full bg-fill">
        <span
          className="block h-full rounded-full bg-success transition-[width]"
          style={{ width: `${share}%` }}
        />
      </span>
    </span>
  );
}

/**
 * One day's receiving (ADR-0307): its suppliers with the sellers' combined goods; the floor
 * organizer opens a supplier (`?receiving=`), checks the totals against the delivery note, fixes a
 * line if needed and marks it «Тулгасан» (the receipt is posted at once), then closes the day.
 * Ticked suppliers move to another day; one supplier may have several delivery notes (ADR-0403).
 */
export function ReceivingDayPage() {
  const { t } = useTranslation();
  const { id: idParam } = useParams();
  const id = Number.parseInt(idParam ?? '', 10);
  const [params] = useSearchParams();
  const setParam = useSetParam();
  const openId = Number.parseInt(params.get('receiving') ?? '', 10);
  const context = useStoreReceivingContext();
  const mayApprove = context.data?.mayApprove ?? false;
  const batch = useStoreReceivingBatch(Number.isFinite(id) ? id : null);
  const mutations = useStoreReceivingBatchMutations();
  const action = useAction();
  const [asking, setAsking] = useState<'close' | 'cancel' | null>(null);
  const day = batch.data;
  const suppliers = shownNotes(day?.suppliers ?? []);
  const noteLabel = useNoteLabel();
  const reviews = useReceivingPriceReviews(
    day && day.matchedCount > 0 ? [day.id] : [],
    day?.matchedCount ?? 0,
  );
  const mayMove = mayApprove && day?.status === 'OPEN';
  const hasCorrections = suppliers.some((row) => row.corrections > 0);
  const hasReceipts = suppliers.some((row) => row.receiptId !== null);
  const hasReview = (reviews.data?.length ?? 0) > 0;
  const columns = useMemo(
    () =>
      supplierColumns({
        ticks: mayMove,
        corrections: hasCorrections,
        receipts: hasReceipts,
        review: hasReview,
      }),
    [mayMove, hasCorrections, hasReceipts, hasReview],
  );
  // A matched supplier is booked and stays; the rest can be ticked.
  const tickable = suppliers.filter((row) => row.status === 'OPEN').map((row) => row.receivingId);
  const ticks = useTicks(tickable);
  const [moving, setMoving] = useState(false);
  const [adding, setAdding] = useState(false);
  const setArchived = (archived: boolean) =>
    void action.run(async () => {
      await mutations.archive.mutateAsync({ id, archived });
      toast.success(t(`pos.receivingDays.archive.${archived ? 'putToast' : 'backToast'}`));
    });

  const confirm = async () => {
    if (!asking) return;
    const ok = await action.run(async () => {
      await mutations.finish.mutateAsync({ id, step: asking });
      toast.success(
        t(asking === 'close' ? 'pos.receivingDays.closed' : 'pos.receivingDays.cancelledDay'),
      );
    });
    if (ok) setAsking(null);
  };

  return (
    <div>
      <PageHeader
        title={day ? t('pos.receivingDays.dayTitle', { date: day.businessDate }) : ''}
        crumbs={[{ label: t('pos.receivings.title'), to: '/pos/receivings' }]}
        description={day ? [day.warehouseName, day.note].filter(Boolean).join(' · ') : undefined}
        meta={
          day ? (
            <>
              <BatchStatusBadge status={day.status} />
              {day.archivedAt === null ? null : (
                <Badge variant="outline">{t('pos.receivingDays.archive.badge')}</Badge>
              )}
            </>
          ) : undefined
        }
        actions={
          day?.status === 'OPEN' && mayApprove ? (
            <>
              <Button variant="ghost" onClick={() => setAsking('cancel')}>
                {t('pos.receivingDays.cancelDay')}
              </Button>
              <Button variant="outline" onClick={() => setAdding(true)}>
                <Plus />
                {t('pos.receivingDays.notes.addSupplier')}
              </Button>
              <Button onClick={() => setAsking('close')}>{t('pos.receivingDays.close')}</Button>
            </>
          ) : day && mayApprove ? (
            <Button
              variant="outline"
              disabled={mutations.archive.isPending}
              onClick={() => setArchived(day.archivedAt === null)}
            >
              {day.archivedAt === null ? <Archive /> : <ArchiveRestore />}
              {t(`pos.receivingDays.archive.${day.archivedAt === null ? 'put' : 'back'}`)}
            </Button>
          ) : undefined
        }
      />
      <ProblemAlert problem={problemFromError(batch.error)} onRetry={batch.refetch} />
      <ProblemAlert problem={asking === null ? action.problem : null} />
      {day ? (
        <div className="mb-4">
          <FactChips
            facts={[
              { label: t('pos.receivingDays.fields.createdBy'), value: day.createdByName ?? '' },
              {
                label: t('pos.receivingDays.fields.matched'),
                value: <MatchedProgress matched={day.matchedCount} total={day.supplierCount} />,
              },
              { label: t('pos.receivingDays.fields.lines'), value: formatCount(day.lineCount) },
              { label: t('pos.receivingDays.fields.total'), value: formatTugrik(day.totalAmount) },
            ]}
          />
        </div>
      ) : null}
      <div className="@container">
        <div className="grid items-start gap-6 @min-[88rem]:grid-cols-[minmax(0,1fr)_26rem] @min-[88rem]:gap-4">
          <ListCard scroll>
            <ListTable columns={columns}>
              <TableHeader>
                <TableRow>
                  {mayMove ? (
                    <TickHead
                      label={t('pos.receivingDays.moveNotes.tickAll')}
                      ticks={ticks}
                      disabled={tickable.length === 0}
                    />
                  ) : null}
                  <TableHead>{t('pos.receivingDays.fields.suppliers')}</TableHead>
                  <TableHead className="text-right">
                    {t('pos.receivingDays.fields.lines')}
                  </TableHead>
                  <TableHead className="text-right">{t('pos.receivingDays.fields.qty')}</TableHead>
                  <TableHead className="text-right">
                    {t('pos.receivingDays.fields.total')}
                  </TableHead>
                  <TableHead>{t('pos.receivingDays.fields.enteredBy')}</TableHead>
                  {hasCorrections ? (
                    <TableHead className="text-right">
                      {t('pos.receivingDays.fields.corrections')}
                    </TableHead>
                  ) : null}
                  {hasReceipts ? (
                    <TableHead>{t('pos.receivingDays.fields.receipt')}</TableHead>
                  ) : null}
                  {hasReview ? <TableHead>{t('pos.receivingDays.review.column')}</TableHead> : null}
                  <TableHead>{t('pos.receivingDays.fields.status')}</TableHead>
                  <ChevronHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {suppliers.map((row) => {
                  const href = hrefWithParam(params, 'receiving', String(row.receivingId));
                  const name =
                    row.supplierId === null ? t('pos.receivingDays.unassigned') : row.supplierName;
                  const label = noteLabel(row);
                  return (
                    <LinkRow
                      key={row.receivingId}
                      to={href}
                      selected={mayMove && ticks.has(row.receivingId)}
                    >
                      {mayMove ? (
                        <TickCell
                          label={t('pos.receivingDays.moveNotes.tick', {
                            supplier: [name, label].filter(Boolean).join(' · '),
                          })}
                          id={row.receivingId}
                          ticks={ticks}
                          tickable={row.status === 'OPEN'}
                        />
                      ) : null}
                      <TableCell className="whitespace-normal">
                        <Link to={href} className="font-medium underline-offset-4 hover:underline">
                          {name}
                        </Link>
                        {label ? (
                          <span className="block text-[0.8125rem] text-muted-foreground">
                            {label}
                          </span>
                        ) : null}
                        {row.approvedAt ? (
                          <span className="block text-xs text-muted-foreground">
                            {[row.approvedByName, formatUbMinute(row.approvedAt)]
                              .filter(Boolean)
                              .join(' · ')}
                          </span>
                        ) : null}
                      </TableCell>
                      <TableCell className="text-right font-mono">
                        {formatCount(row.lineCount)}
                      </TableCell>
                      <TableCell className="text-right font-mono">
                        {formatQty(row.totalQtyBase)}
                      </TableCell>
                      <TableCell className="text-right font-mono">
                        {formatTugrik(row.totalAmount)}
                      </TableCell>
                      <TruncateCell text={row.enteredByNames.join(', ')} />
                      {hasCorrections ? (
                        <TableCell className="text-right font-mono">
                          {row.corrections > 0 ? formatCount(row.corrections) : ''}
                        </TableCell>
                      ) : null}
                      {hasReceipts ? (
                        <TableCell className="font-mono">
                          {row.receiptId !== null ? (
                            <Link
                              className="text-link underline-offset-2 hover:underline"
                              to={`/inventory/receipts/${row.receiptId}`}
                              onClick={(event) => event.stopPropagation()}
                            >
                              {row.receiptNumber ?? String(row.receiptId)}
                            </Link>
                          ) : null}
                        </TableCell>
                      ) : null}
                      {hasReview ? (
                        <TableCell>
                          <PriceReviewCell
                            notes={(reviews.data ?? []).filter(
                              (note) => note.receivingId === row.receivingId,
                            )}
                          />
                        </TableCell>
                      ) : null}
                      <TableCell>
                        <Badge variant={SUPPLIER_BADGE[row.status]}>
                          {t(`pos.receivingDays.supplierStatuses.${row.status}`)}
                        </Badge>
                      </TableCell>
                    </LinkRow>
                  );
                })}
              </TableBody>
            </ListTable>
            {day && suppliers.length === 0 ? (
              <EmptyState
                icon={Truck}
                title={t('pos.receivingDays.noSuppliers')}
                action={
                  <p className="text-sm text-muted-foreground">
                    {t('pos.receivingDays.noSuppliersHint')}
                  </p>
                }
              />
            ) : null}
          </ListCard>
          {day && (mayApprove || (context.data?.maySeePrices ?? false)) ? (
            <DayStaffSection batchId={day.id} />
          ) : null}
        </div>
      </div>
      <SelectionBar count={ticks.ids.length} onClear={ticks.clear}>
        <Button size="sm" onClick={() => setMoving(true)}>
          <ArrowRightLeft />
          {t('pos.receivingDays.moveNotes.open')}
        </Button>
      </SelectionBar>
      <ReceivingPanel
        receivingId={openId > 0 ? openId : null}
        mayApprove={mayApprove}
        mayManage={context.data?.mayManage ?? false}
        onClose={() => setParam('receiving', null)}
        onOpen={(receivingId) => setParam('receiving', String(receivingId))}
      />
      <Dialog open={moving} onOpenChange={setMoving}>
        {moving && day ? (
          <MoveNotesDialog
            day={day}
            receivingIds={ticks.ids}
            onClose={(movedTo) => {
              setMoving(false);
              if (movedTo !== null) ticks.clear();
            }}
          />
        ) : null}
      </Dialog>
      <Dialog open={adding} onOpenChange={setAdding}>
        {adding && day ? (
          <NewNoteDialog
            batchId={day.id}
            onClose={(receivingId) => {
              setAdding(false);
              if (receivingId !== null) setParam('receiving', String(receivingId));
            }}
          />
        ) : null}
      </Dialog>
      <ConfirmDialog
        open={asking !== null}
        title={
          asking === 'close'
            ? t('pos.receivingDays.closeTitle')
            : t('pos.receivingDays.cancelDayTitle')
        }
        description={
          asking === 'close'
            ? t('pos.receivingDays.closeHint')
            : t('pos.receivingDays.cancelDayHint')
        }
        confirmLabel={
          asking === 'close' ? t('pos.receivingDays.close') : t('pos.receivingDays.cancelDay')
        }
        variant={asking === 'cancel' ? 'destructive' : 'default'}
        pending={mutations.finish.isPending}
        problem={asking === null ? null : action.problem}
        onConfirm={() => void confirm()}
        onClose={() => {
          setAsking(null);
          action.clear();
        }}
      />
    </div>
  );
}
