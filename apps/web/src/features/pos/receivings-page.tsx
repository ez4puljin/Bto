import {
  STORE_RECEIVING_DELETE_REASONS,
  STORE_RECEIVING_STATUSES,
  type StoreReceivingDeleteReason,
} from '@tugeel/shared/inventory';
import {
  ArrowRightLeft,
  FilePlus2,
  ImageIcon,
  PackageCheck,
  Pencil,
  Plus,
  Trash2,
  TrendingUp,
} from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import { useApiClient } from '@/app/api-client-context';
import { useHasPermission } from '@/app/auth-context';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { DialogFormFooter, FormField } from '@/components/form';
import {
  ChevronHead,
  EmptyState,
  FilterBar,
  LinkRow,
  ListCard,
  ListTable,
  LoadMore,
  SkeletonRows,
  SpacerCell,
  SpacerHead,
  TruncateCell,
} from '@/components/list';
import { NativeSelect } from '@/components/native-select';
import { PageHeader } from '@/components/page-header';
import { ProblemAlert } from '@/components/problem-alert';
import { FactChips, PanelSection, RecordSheet } from '@/components/record-sheet';
import { SelectionBar } from '@/components/selection-bar';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import type { ColumnSpec } from '@/lib/column-layout';
import { formatUbDateTime, formatUbTime } from '@/lib/dayjs';
import { formatCount, formatQty, formatTugrik } from '@/lib/money';
import { problemFromError } from '@/lib/problem';
import { hrefWithParam, useSetParam } from '@/lib/search-params';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import { randomUuid } from '@/lib/uuid';
import { PriceReviewLine } from '@/features/inventory/receipt-price-reviews';
import { reviewProgress, useReviewsOfReceipt } from '@/features/inventory/receipt-price-status';
import { type PickedSupplier, SupplierPicker } from '@/features/partners/supplier-picker';
import {
  type StoreReceivingDetail,
  type StoreReceivingLine,
  type StoreReceivingStatus,
  useStoreReceiving,
  useStoreReceivingBatch,
  useStoreReceivingBatchMutations,
  useStoreReceivingContext,
  useStoreReceivingMutations,
  useStoreReceivings,
} from './receivings-api';
import { AddLineDialog } from './receiving-add-line';
import { DocNoDialog, MoveLinesDialog, NewNoteDialog, TickCell, TickHead } from './receiving-moves';
import { shownNotes, useNoteLabel, useTicks } from './receiving-notes';
import { ReceivingDaysTab, ReceivingWorkTab } from './receiving-days';

const isStatus = (value: string | null): value is StoreReceivingStatus =>
  STORE_RECEIVING_STATUSES.some((entry) => entry === value);

const STATUS_BADGE: Record<StoreReceivingStatus, 'default' | 'warning' | 'success' | 'outline'> = {
  OPEN: 'default',
  SUBMITTED: 'warning',
  APPROVED: 'success',
  CANCELLED: 'outline',
};

export function StatusBadge({ status }: { status: StoreReceivingStatus }) {
  const { t } = useTranslation();
  return <Badge variant={STATUS_BADGE[status]}>{t(`pos.receivings.statuses.${status}`)}</Badge>;
}

/** The list's columns (ADR-0201): who brought what, when, and where it stands. */
const COLUMNS: readonly ColumnSpec[] = [
  { key: 'number', kind: 'code', width: 6 },
  { key: 'createdAt', kind: 'datetime', width: 11 },
  { key: 'supplier', kind: 'text', weight: 3, min: 12 },
  { key: 'createdBy', kind: 'text', weight: 2, min: 10, drop: 2 },
  { key: 'lines', kind: 'count', drop: 1 },
  { key: 'total', kind: 'money' },
  { key: 'status', kind: 'status', width: 9 },
  { key: 'spacer', kind: 'spacer' },
  { key: 'chevron', kind: 'chevron' },
];

/**
 * «Бараа хүлээн авалт» (ADR-0272): the supermarket sellers' delivery notes from the staff app; the
 * floor organizer opens one (`?receiving=`), sees its photo and the prices that changed, and
 * approves it into a goods receipt, returns it to the sellers or cancels it.
 */
export function PosReceivingsPage() {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const context = useStoreReceivingContext();
  const mayReadWork = (context.data?.mayApprove ?? false) || (context.data?.maySeePrices ?? false);
  const asked = params.get('tab');
  const tab = asked === 'notes' || (asked === 'work' && mayReadWork) ? asked : 'days';
  return (
    <div>
      <PageHeader
        title={t('pos.receivings.title')}
        description={t('pos.receivingDays.description')}
      />
      <Tabs
        value={tab}
        onValueChange={(next) => setParams(next === 'days' ? {} : { tab: next }, { replace: true })}
      >
        <TabsList aria-label={t('pos.receivingDays.tabs.label')} className="mb-4">
          <TabsTrigger value="days">{t('pos.receivingDays.tabs.days')}</TabsTrigger>
          <TabsTrigger value="notes">{t('pos.receivingDays.tabs.notes')}</TabsTrigger>
          {mayReadWork ? (
            <TabsTrigger value="work">{t('pos.receivingDays.tabs.work')}</TabsTrigger>
          ) : null}
        </TabsList>
        <TabsContent value="days">
          <ReceivingDaysTab mayApprove={context.data?.mayApprove ?? false} />
        </TabsContent>
        <TabsContent value="notes">
          <SellerNotesTab />
        </TabsContent>
        {mayReadWork ? (
          <TabsContent value="work">
            <ReceivingWorkTab />
          </TabsContent>
        ) : null}
      </Tabs>
    </div>
  );
}

/** The sellers' own delivery notes of the older flow (ADR-0272). */
function SellerNotesTab() {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const setParam = useSetParam();
  const statusParam = params.get('status');
  const status = isStatus(statusParam) ? statusParam : undefined;
  const openId = Number.parseInt(params.get('receiving') ?? '', 10);
  const context = useStoreReceivingContext();
  const list = useStoreReceivings(status ? { status } : {});
  const waiting = useStoreReceivings({ status: 'SUBMITTED' });
  const rows = list.data?.pages.flatMap((page) => page.data) ?? [];
  const waitingCount = waiting.data?.pages[0]?.data.length ?? 0;

  return (
    <div>
      <p className="mb-3 text-sm text-muted-foreground">{t('pos.receivings.description')}</p>
      <FilterBar>
        <NativeSelect
          variant="filter"
          aria-label={t('pos.receivings.fields.status')}
          value={status ?? ''}
          onChange={(event) => setParam('status', event.target.value)}
        >
          <option value="">{t('pos.receivings.allStatuses')}</option>
          {STORE_RECEIVING_STATUSES.map((value) => (
            <option key={value} value={value}>
              {t(`pos.receivings.statuses.${value}`)}
            </option>
          ))}
        </NativeSelect>
        {context.data?.mayApprove && waitingCount > 0 ? (
          <Link
            to={hrefWithParam(params, 'status', 'SUBMITTED')}
            className="self-center font-medium text-warning underline-offset-4 hover:underline"
          >
            {t('pos.receivings.waiting', { count: waitingCount })}
          </Link>
        ) : null}
      </FilterBar>
      <ProblemAlert problem={problemFromError(list.error)} onRetry={list.refetch} />
      <ListCard scroll>
        <ListTable columns={COLUMNS}>
          <TableHeader>
            <TableRow>
              <TableHead>{t('pos.receivings.fields.number')}</TableHead>
              <TableHead>{t('pos.receivings.fields.createdAt')}</TableHead>
              <TableHead>{t('pos.receivings.fields.supplier')}</TableHead>
              <TableHead>{t('pos.receivings.fields.createdBy')}</TableHead>
              <TableHead className="text-right">{t('pos.receivings.fields.lines')}</TableHead>
              <TableHead className="text-right">{t('pos.receivings.fields.total')}</TableHead>
              <TableHead>{t('pos.receivings.fields.status')}</TableHead>
              <SpacerHead />
              <ChevronHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {list.isPending ? <SkeletonRows columns={9} /> : null}
            {rows.map((row) => {
              const href = hrefWithParam(params, 'receiving', String(row.id));
              return (
                <LinkRow key={row.id} to={href}>
                  <TableCell className="font-mono">
                    <Link to={href} className="font-medium underline-offset-4 hover:underline">
                      {row.id}
                    </Link>
                  </TableCell>
                  <TableCell className="font-mono">
                    {formatUbDateTime(Date.parse(row.createdAt))}
                  </TableCell>
                  <TruncateCell text={row.supplierName}>{row.supplierName}</TruncateCell>
                  <TruncateCell text={row.createdByName ?? ''}>
                    {row.createdByName ?? ''}
                  </TruncateCell>
                  <TableCell className="text-right font-mono">
                    {formatCount(row.lineCount)}
                  </TableCell>
                  <TableCell className="text-right font-mono">
                    {formatTugrik(row.totalAmount)}
                  </TableCell>
                  <TableCell>
                    <StatusBadge status={row.status} />
                  </TableCell>
                  <SpacerCell />
                </LinkRow>
              );
            })}
          </TableBody>
        </ListTable>
        {!list.isPending && rows.length === 0 ? (
          <EmptyState
            icon={PackageCheck}
            title={t('pos.receivings.empty')}
            action={
              <p className="text-sm text-muted-foreground">{t('pos.receivings.emptyHint')}</p>
            }
            {...(status
              ? { onClearFilters: () => setParams({ tab: 'notes' }, { replace: true }) }
              : {})}
          />
        ) : null}
        <LoadMore query={list} />
      </ListCard>
      <ReceivingPanel
        receivingId={openId > 0 ? openId : null}
        mayApprove={context.data?.mayApprove ?? false}
        mayManage={context.data?.mayManage ?? false}
        onClose={() => setParam('receiving', null)}
      />
    </div>
  );
}

export function ReceivingPanel(props: {
  receivingId: number | null;
  mayApprove: boolean;
  mayManage: boolean;
  onClose: () => void;
  /** Opens another note of the day in the panel (ADR-0403). */
  onOpen?: (receivingId: number) => void;
}) {
  const { t } = useTranslation();
  const entry = useStoreReceiving(props.receivingId);
  const detail = entry.data;
  return (
    <RecordSheet
      open={props.receivingId !== null}
      onClose={props.onClose}
      title={detail ? t('pos.receivings.panelTitle', { id: detail.id }) : ''}
      description={
        detail
          ? [
              detail.supplierId === null ? t('pos.receivingDays.unassigned') : detail.supplierName,
              formatUbDateTime(Date.parse(detail.createdAt)),
            ]
              .filter(Boolean)
              .join(' · ')
          : ''
      }
      badges={detail ? <StatusBadge status={detail.status} /> : null}
    >
      <ProblemAlert problem={problemFromError(entry.error)} onRetry={entry.refetch} />
      {detail ? (
        <ReceivingBody
          key={detail.id}
          detail={detail}
          mayApprove={props.mayApprove}
          mayManage={props.mayManage}
          onClose={props.onClose}
          {...(props.onOpen ? { onOpen: props.onOpen } : {})}
        />
      ) : null}
    </RecordSheet>
  );
}

function ReceivingBody(props: {
  detail: StoreReceivingDetail;
  mayApprove: boolean;
  mayManage: boolean;
  onClose: () => void;
  /** Opens another note of the day in the panel (ADR-0403). */
  onOpen?: (receivingId: number) => void;
}) {
  const { detail } = props;
  const { t } = useTranslation();
  const api = useApiClient();
  const mutations = useStoreReceivingMutations();
  const action = useAction();
  const [asking, setAsking] = useState<'approve' | 'return' | 'cancel' | null>(null);
  const [reason, setReason] = useState('');
  const inBatch = detail.batchId !== null;
  const reviewing =
    props.mayApprove && (detail.status === 'SUBMITTED' || (inBatch && detail.status === 'OPEN'));
  const editable = (detail.status === 'OPEN' && (props.mayManage || props.mayApprove)) || reviewing;
  const showPrevious = detail.lines.some((line) => line.previous !== null);
  const showEntered = detail.lines.some((line) => line.enteredByName !== null);
  const [editing, setEditing] = useState<StoreReceivingLine | null>(null);
  const [moving, setMoving] = useState<StoreReceivingLine | null>(null);
  const [deleting, setDeleting] = useState<StoreReceivingLine | null>(null);
  const [adding, setAdding] = useState(false);
  const unassigned = detail.supplierId === null;
  // The organizer adds what the sellers could not scan (owner 2026-12-13).
  const mayAdd = inBatch && detail.status === 'OPEN' && props.mayApprove && !unassigned;
  const priceUps = detail.lines.filter(isPriceUp).length;
  const maySeeChanges = useHasPermission('pricing.labels.followup');
  const batchId = detail.batchId;
  const day = useStoreReceivingBatch(batchId);
  const batchMutations = useStoreReceivingBatchMutations();
  const noteLabel = useNoteLabel();
  const siblings = unassigned
    ? []
    : shownNotes(day.data?.suppliers ?? []).filter((row) => row.supplierId === detail.supplierId);
  // The organizer ticks goods to split them over notes or send them elsewhere (ADR-0403).
  const maySplit = inBatch && detail.status === 'OPEN' && props.mayApprove;
  const ticks = useTicks(detail.lines.map((line) => line.id));
  const [splitKey, setSplitKey] = useState(() => randomUuid());
  const [movingTicked, setMovingTicked] = useState(false);
  const [addingNote, setAddingNote] = useState(false);
  const [editingDocNo, setEditingDocNo] = useState(false);
  const reviews = useReviewsOfReceipt(detail.receiptId);
  const reviewOf = new Map((reviews.data ?? []).map((row) => [row.productId, row]));
  const progress = reviewProgress(reviews.data);
  const split = () =>
    void action.run(async () => {
      if (batchId === null) return;
      const count = ticks.ids.length;
      await batchMutations.moveLines.mutateAsync({
        id: batchId,
        key: splitKey,
        lineIds: ticks.ids,
      });
      setSplitKey(randomUuid());
      ticks.clear();
      toast.success(t('pos.receivingDays.move.split', { count }));
    });
  const mayMove = inBatch && detail.status === 'OPEN' && (props.mayManage || props.mayApprove);

  const viewPhoto = () =>
    void action.run(async () => {
      const { data } = await api.GET('/api/v1/store-receivings/{id}/note-photo', {
        params: { path: { id: detail.id } },
        parseAs: 'blob',
      });
      if (!(data instanceof Blob)) throw new Error('the delivery note photo did not load');
      window.open(URL.createObjectURL(data), '_blank', 'noopener');
    });

  const confirm = async () => {
    const ok = await action.run(async () => {
      if (asking === 'return') {
        await mutations.returnToSeller.mutateAsync({ id: detail.id, reason: reason.trim() });
        toast.success(t('pos.receivings.returned'));
        return;
      }
      if (asking === 'approve') {
        const approved = await mutations.step.mutateAsync({ id: detail.id, step: 'approve' });
        toast.success(
          t(inBatch ? 'pos.receivingDays.matchedToast' : 'pos.receivings.approved', {
            number: approved.receiptNumber ?? '',
          }),
        );
        return;
      }
      await mutations.step.mutateAsync({ id: detail.id, step: 'cancel' });
      toast.success(t('pos.receivings.cancelled'));
    });
    if (ok) {
      setAsking(null);
      setReason('');
    }
  };

  const facts = [
    { label: t('pos.receivings.fields.store'), value: detail.warehouseName },
    { label: t('pos.receivings.fields.createdBy'), value: detail.createdByName ?? '' },
    { label: t('pos.receivings.fields.total'), value: formatTugrik(detail.totalAmount) },
    ...(detail.supplierDocNo || maySplit
      ? [
          {
            label: t('pos.receivings.fields.docNo'),
            value: maySplit ? (
              <button
                type="button"
                className="inline-flex items-center gap-1.5 text-link underline-offset-2 hover:underline touch:min-h-11"
                aria-label={t('pos.receivingDays.notes.editDocNo')}
                onClick={() => setEditingDocNo(true)}
              >
                {detail.supplierDocNo ?? t('common.none')}
                <Pencil aria-hidden className="size-3.5" />
              </button>
            ) : (
              detail.supplierDocNo
            ),
          },
        ]
      : []),
    ...(detail.receiptId !== null
      ? [
          {
            label: t('pos.receivings.fields.receipt'),
            value: (
              <Link
                className="font-mono text-link underline-offset-2 hover:underline"
                to={`/inventory/receipts/${detail.receiptId}`}
              >
                {detail.receiptNumber ?? String(detail.receiptId)}
              </Link>
            ),
          },
        ]
      : []),
    ...(detail.approvedByName
      ? [{ label: t('pos.receivings.fields.approvedBy'), value: detail.approvedByName }]
      : []),
    ...(progress
      ? [
          {
            label: t('inventory.receipt.priceReview.progress'),
            value: t('inventory.receipt.priceReview.progressOf', progress),
          },
        ]
      : []),
  ];

  return (
    <div className="flex flex-col gap-5">
      {siblings.length > 1 && props.onOpen ? (
        <nav
          aria-label={t('pos.receivingDays.notes.strip')}
          className="flex flex-wrap items-center gap-2"
        >
          {siblings.map((row) => (
            <Button
              key={row.receivingId}
              size="sm"
              variant={row.receivingId === detail.id ? 'secondary' : 'outline'}
              aria-current={row.receivingId === detail.id ? 'true' : undefined}
              onClick={() => props.onOpen?.(row.receivingId)}
            >
              {row.status === 'APPROVED' ? <PackageCheck className="text-success" /> : null}
              {noteLabel(row)}
              <span className="font-mono text-muted-foreground">{formatCount(row.lineCount)}</span>
            </Button>
          ))}
        </nav>
      ) : null}
      <FactChips
        facts={[
          ...facts,
          { label: t('pos.receivingDays.fields.qty'), value: formatQty(detail.totalQtyBase) },
        ]}
      />
      {detail.returnNote ? (
        <p className="rounded-lg bg-warning-soft px-3 py-2 text-sm text-warning">
          {t('pos.receivings.fields.returnNote')}: {detail.returnNote}
        </p>
      ) : null}
      {detail.note ? (
        <p className="text-sm text-muted-foreground">
          {t('pos.receivings.fields.note')}: {detail.note}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        {detail.hasPhoto ? (
          <Button variant="outline" onClick={viewPhoto}>
            <ImageIcon />
            {t('pos.receivings.photo')}
          </Button>
        ) : inBatch ? null : (
          <Badge variant="outline">{t('pos.receivings.noPhoto')}</Badge>
        )}
        {detail.priceChangedCount > 0 ? (
          <Badge variant="warning">
            {t('pos.receivings.priceChangedCount', { count: detail.priceChangedCount })}
          </Badge>
        ) : null}
        {priceUps > 0 ? (
          <Badge variant="warning">
            <TrendingUp />
            {t('pos.receivingDays.priceUpCount', { count: priceUps })}
          </Badge>
        ) : null}
        {priceUps > 0 && detail.status === 'APPROVED' && maySeeChanges ? (
          <Link
            className="text-sm text-link underline-offset-2 hover:underline"
            to="/pricing/changes"
          >
            {t('pos.receivingDays.priceChangesLink')}
          </Link>
        ) : null}
        <span className="grow" />
        {reviewing ? (
          <>
            {inBatch ? null : (
              <Button variant="outline" onClick={() => setAsking('return')}>
                {t('pos.receivings.return')}
              </Button>
            )}
            <Button
              onClick={() => setAsking('approve')}
              disabled={detail.lines.length === 0 || unassigned}
            >
              {inBatch ? t('pos.receivingDays.match') : t('pos.receivings.approve')}
            </Button>
          </>
        ) : null}
        {mayAdd ? (
          <Button variant="outline" onClick={() => setAdding(true)}>
            <Plus />
            {t('pos.receivingDays.addLine')}
          </Button>
        ) : null}
        {mayAdd ? (
          <Button variant="outline" onClick={() => setAddingNote(true)}>
            <FilePlus2 />
            {t('pos.receivingDays.notes.add')}
          </Button>
        ) : null}
        {editable ? (
          <Button variant="ghost" onClick={() => setAsking('cancel')}>
            {t('pos.receivings.cancel')}
          </Button>
        ) : null}
      </div>
      {unassigned && detail.status === 'OPEN' ? (
        <p className="rounded-lg bg-warning-soft px-3 py-2 text-sm text-warning">
          {t('pos.receivingDays.unassignedHint')}
        </p>
      ) : null}
      <ProblemAlert problem={asking === null ? action.problem : null} />
      <PanelSection title={t('pos.receivings.fields.lines')}>
        {maySplit && detail.lines.length > 0 ? (
          <p className="mb-2 text-sm text-muted-foreground">{t('pos.receivingDays.move.hint')}</p>
        ) : null}
        <div className="overflow-x-auto rounded-lg border border-border">
          <Table>
            <TableHeader>
              <TableRow>
                {maySplit ? (
                  <TickHead
                    label={t('pos.receivingDays.move.tickAll')}
                    ticks={ticks}
                    disabled={detail.lines.length === 0}
                  />
                ) : null}
                <TableHead className="w-full">{t('pos.receivings.fields.product')}</TableHead>
                <TableHead className="text-right">{t('pos.receivings.fields.qty')}</TableHead>
                <TableHead>{t('pos.receivings.fields.unit')}</TableHead>
                <TableHead className="text-right">{t('pos.receivings.fields.unitPrice')}</TableHead>
                {showPrevious ? (
                  <TableHead className="text-right">
                    {t('pos.receivings.fields.previous')}
                  </TableHead>
                ) : null}
                <TableHead className="text-right">{t('pos.receivings.fields.amount')}</TableHead>
                {showEntered ? (
                  <TableHead>{t('pos.receivingDays.fields.enteredBy')}</TableHead>
                ) : null}
                {editable ? <TableHead /> : null}
              </TableRow>
            </TableHeader>
            <TableBody>
              {detail.lines.map((line) => (
                <TableRow
                  key={line.id}
                  data-state={maySplit && ticks.has(line.id) ? 'selected' : undefined}
                  className={line.priceChanged ? 'bg-warning-soft' : ''}
                >
                  {maySplit ? (
                    <TickCell
                      label={t('pos.receivingDays.move.tickLine', { product: line.productName })}
                      id={line.id}
                      ticks={ticks}
                    />
                  ) : null}
                  <TableCell className="min-w-48 whitespace-normal">
                    <span className="font-mono text-muted-foreground">{line.productSku}</span>{' '}
                    {line.productName}
                    <PriceReviewLine
                      review={reviewOf.get(line.productId)}
                      receiptNumber={detail.receiptNumber}
                    />
                  </TableCell>
                  <TableCell className="text-right font-mono">
                    {formatQty(line.enteredQty)}
                  </TableCell>
                  <TableCell>{line.unitName}</TableCell>
                  <TableCell className="text-right font-mono">
                    {formatTugrik(line.unitPrice)}
                  </TableCell>
                  {showPrevious ? (
                    <TableCell className="text-right font-mono">
                      {line.previous ? (
                        <span className={line.priceChanged ? 'font-semibold text-warning' : ''}>
                          {isPriceUp(line) ? (
                            <TrendingUp
                              className="mr-1 inline size-4"
                              aria-label={t('pos.receivingDays.priceUp')}
                            />
                          ) : null}
                          {formatTugrik(line.previous.unitPrice)}
                        </span>
                      ) : (
                        <span className="text-muted-foreground">
                          {t('pos.receivings.noPrevious')}
                        </span>
                      )}
                    </TableCell>
                  ) : null}
                  <TableCell className="text-right font-mono">
                    {formatTugrik(line.amount)}
                  </TableCell>
                  {showEntered ? (
                    <TableCell className="whitespace-nowrap">
                      {line.enteredByName ?? ''}
                      {line.enteredByName ? (
                        <span className="ml-1 font-mono text-xs text-muted-foreground">
                          {formatUbTime(line.enteredAt)}
                        </span>
                      ) : null}
                      {line.correctionCount > 0 ? (
                        <Badge variant="warning" className="ml-2">
                          {line.qtyBefore !== null
                            ? t('pos.receivingDays.staff.qtyChange', {
                                before: formatQty(line.qtyBefore),
                                after: formatQty(line.enteredQty),
                              })
                            : t('pos.receivingDays.correctedCount', {
                                count: line.correctionCount,
                              })}
                        </Badge>
                      ) : null}
                    </TableCell>
                  ) : null}
                  {editable ? (
                    <TableCell className="whitespace-nowrap">
                      {mayMove ? (
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label={t('pos.receivingDays.moveLine')}
                          title={t('pos.receivingDays.moveLine')}
                          onClick={() => setMoving(line)}
                        >
                          <ArrowRightLeft />
                        </Button>
                      ) : null}
                      {props.mayApprove ? (
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label={t('pos.receivingDays.editLine')}
                          onClick={() => setEditing(line)}
                        >
                          <Pencil />
                        </Button>
                      ) : null}
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={t('pos.receivings.removeLine')}
                        onClick={() => {
                          if (line.deletionAsksReason) setDeleting(line);
                          else {
                            void action.run(() =>
                              mutations.deleteLine.mutateAsync({ id: detail.id, lineId: line.id }),
                            );
                          }
                        }}
                      >
                        <Trash2 />
                      </Button>
                    </TableCell>
                  ) : null}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
        {maySplit ? (
          <SelectionBar count={ticks.ids.length} onClear={ticks.clear}>
            {unassigned ? null : (
              <Button
                size="sm"
                // Every line on a new note is the same note again.
                disabled={ticks.all || batchMutations.moveLines.isPending}
                onClick={split}
              >
                <FilePlus2 />
                {t('pos.receivingDays.move.toNew')}
              </Button>
            )}
            <Button size="sm" variant="outline" onClick={() => setMovingTicked(true)}>
              <ArrowRightLeft />
              {t('pos.receivingDays.move.open')}
            </Button>
          </SelectionBar>
        ) : null}
      </PanelSection>
      <ConfirmDialog
        open={asking !== null}
        title={
          asking === 'approve' && inBatch
            ? t('pos.receivingDays.matchTitle', { supplier: detail.supplierName })
            : asking === 'approve'
              ? t('pos.receivings.approveTitle')
              : asking === 'return'
                ? t('pos.receivings.returnTitle')
                : t('pos.receivings.cancelTitle')
        }
        description={
          asking === 'approve' && inBatch
            ? t('pos.receivingDays.matchHint', {
                amount: formatTugrik(detail.totalAmount),
                qty: formatQty(detail.totalQtyBase),
              })
            : asking === 'approve'
              ? t('pos.receivings.approveHint')
              : asking === 'return'
                ? t('pos.receivings.returnHint')
                : t('pos.receivings.cancelHint')
        }
        confirmLabel={
          asking === 'approve' && inBatch
            ? t('pos.receivingDays.match')
            : asking === 'approve'
              ? t('pos.receivings.approve')
              : asking === 'return'
                ? t('pos.receivings.return')
                : t('pos.receivings.cancel')
        }
        variant={asking === 'cancel' ? 'destructive' : 'default'}
        initialFocus={asking === 'return' ? 'first' : 'confirm'}
        disabled={asking === 'return' && reason.trim() === ''}
        pending={mutations.step.isPending || mutations.returnToSeller.isPending}
        problem={asking === null ? null : action.problem}
        onConfirm={() => void confirm()}
        onClose={() => {
          setAsking(null);
          action.clear();
        }}
      >
        {asking === 'return' ? (
          <Textarea
            aria-label={t('pos.receivings.returnReason')}
            placeholder={t('pos.receivings.returnReason')}
            maxLength={500}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
        ) : null}
      </ConfirmDialog>
      <Dialog open={movingTicked} onOpenChange={setMovingTicked}>
        {movingTicked && batchId !== null ? (
          <MoveLinesDialog
            detail={detail}
            batchId={batchId}
            lineIds={ticks.ids}
            onClose={(moved) => {
              setMovingTicked(false);
              if (!moved) return;
              if (ticks.all) props.onClose();
              else ticks.clear();
            }}
          />
        ) : null}
      </Dialog>
      <Dialog open={addingNote} onOpenChange={setAddingNote}>
        {addingNote && batchId !== null && detail.supplierId !== null ? (
          <NewNoteDialog
            batchId={batchId}
            supplier={{ id: detail.supplierId, name: detail.supplierName }}
            onClose={(receivingId) => {
              setAddingNote(false);
              if (receivingId !== null) props.onOpen?.(receivingId);
            }}
          />
        ) : null}
      </Dialog>
      <Dialog open={editingDocNo} onOpenChange={setEditingDocNo}>
        {editingDocNo ? (
          <DocNoDialog detail={detail} onClose={() => setEditingDocNo(false)} />
        ) : null}
      </Dialog>
      <Dialog open={editing !== null} onOpenChange={(open) => !open && setEditing(null)}>
        {editing ? (
          <LineEditDialog receivingId={detail.id} line={editing} onClose={() => setEditing(null)} />
        ) : null}
      </Dialog>
      <Dialog open={adding} onOpenChange={(open) => !open && setAdding(false)}>
        {adding ? <AddLineDialog detail={detail} onClose={() => setAdding(false)} /> : null}
      </Dialog>
      <Dialog open={deleting !== null} onOpenChange={(open) => !open && setDeleting(null)}>
        {deleting ? (
          <DeleteReasonDialog
            receivingId={detail.id}
            line={deleting}
            onClose={() => setDeleting(null)}
          />
        ) : null}
      </Dialog>
      <Dialog open={moving !== null} onOpenChange={(open) => !open && setMoving(null)}>
        {moving && detail.batchId !== null ? (
          <MoveLineDialog
            batchId={detail.batchId}
            line={moving}
            onClose={(movedTo) => {
              setMoving(null);
              if (movedTo !== null && detail.lines.length <= 1) props.onClose();
            }}
          />
        ) : null}
      </Dialog>
    </div>
  );
}

/** The note's price is above the product's last receipt price (owner 2026-12-13). */
function isPriceUp(line: StoreReceivingLine): boolean {
  return (
    line.priceChanged &&
    line.previous !== null &&
    Number(line.unitPrice) > Number(line.previous.unitPrice)
  );
}

/**
 * Why the organizer deletes a seller's line (ADR-0392): picking the reason deletes it. Only the
 * seller's own mistake counts in the seller's KPI.
 */
function DeleteReasonDialog(props: {
  receivingId: number;
  line: StoreReceivingLine;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const mutations = useStoreReceivingMutations();
  const action = useAction();
  const remove = (reason: StoreReceivingDeleteReason) =>
    void action.run(async () => {
      await mutations.deleteLine.mutateAsync({
        id: props.receivingId,
        lineId: props.line.id,
        reason,
      });
      toast.success(t('pos.receivings.deleteReason.done'));
      props.onClose();
    });
  return (
    <DialogContent size="sm" guard={false} closeLabel={t('common.close')}>
      <DialogHeader>
        <DialogTitle>{t('pos.receivings.deleteReason.title')}</DialogTitle>
        <DialogDescription>
          {t('pos.receivings.deleteReason.hint', {
            product: props.line.productName,
            name: props.line.enteredByName ?? '',
          })}
        </DialogDescription>
      </DialogHeader>
      <div className="grid gap-2">
        {STORE_RECEIVING_DELETE_REASONS.map((reason) => (
          <Button
            key={reason}
            type="button"
            variant="outline"
            className="h-11 justify-start"
            disabled={mutations.deleteLine.isPending}
            onClick={() => remove(reason)}
          >
            {t(`pos.receivings.deleteReason.${reason}`)}
          </Button>
        ))}
      </div>
      <ProblemAlert problem={action.problem} />
    </DialogContent>
  );
}

/** The floor organizer fixes a seller's quantity or price (counted as a correction, ADR-0307). */
function LineEditDialog(props: {
  receivingId: number;
  line: StoreReceivingLine;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const mutations = useStoreReceivingMutations();
  const action = useAction();
  const [qty, setQty] = useState(props.line.enteredQty);
  const [price, setPrice] = useState(props.line.unitPrice.replace(/\.00$/, ''));
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void action.run(async () => {
      await mutations.putLine.mutateAsync({
        id: props.receivingId,
        body: {
          productUnitId: props.line.productUnitId,
          qty: qty.trim().replace(',', '.'),
          unitPrice: price.trim().replace(',', '.'),
        },
      });
      toast.success(t('pos.receivingDays.lineSaved'));
      props.onClose();
    });
  };
  return (
    <DialogContent size="sm" closeLabel={t('common.close')}>
      <form onSubmit={submit} className="flex flex-col gap-4">
        <DialogHeader>
          <DialogTitle>
            {t('pos.receivingDays.editTitle', { product: props.line.productName })}
          </DialogTitle>
        </DialogHeader>
        <p className="text-sm text-muted-foreground">{t('pos.receivingDays.editHint')}</p>
        <ProblemAlert problem={action.problem} />
        <FormField
          label={`${t('pos.receivings.fields.qty')} (${props.line.unitName})`}
          htmlFor="line-qty"
        >
          <Input
            id="line-qty"
            inputMode="decimal"
            value={qty}
            autoFocus
            onChange={(event) => setQty(event.target.value)}
          />
        </FormField>
        <FormField label={t('pos.receivings.fields.unitPrice')} htmlFor="line-price">
          <Input
            id="line-price"
            inputMode="decimal"
            value={price}
            onChange={(event) => setPrice(event.target.value)}
          />
        </FormField>
        <DialogFormFooter
          pending={mutations.putLine.isPending}
          disabled={qty.trim() === '' || price.trim() === ''}
          submitLabel={t('common.save')}
          onCancel={props.onClose}
        />
      </form>
    </DialogContent>
  );
}

/** Moves a line of the day to the supplier it really came from (owner 2026-12-09). */
function MoveLineDialog(props: {
  batchId: number;
  line: StoreReceivingLine;
  onClose: (movedTo: number | null) => void;
}) {
  const { t } = useTranslation();
  const mutations = useStoreReceivingMutations();
  const action = useAction();
  const [supplier, setSupplier] = useState<PickedSupplier | null>(null);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (supplier === null) return;
    void action.run(async () => {
      await mutations.move.mutateAsync({
        id: props.batchId,
        lineId: props.line.id,
        supplierId: supplier.id,
      });
      toast.success(t('pos.receivingDays.movedTo', { supplier: supplier.name }));
      props.onClose(supplier.id);
    });
  };
  return (
    <DialogContent size="sm" closeLabel={t('common.close')}>
      <form onSubmit={submit} className="flex flex-col gap-4">
        <DialogHeader>
          <DialogTitle>{t('pos.receivingDays.moveTitle')}</DialogTitle>
        </DialogHeader>
        <p className="text-sm text-muted-foreground">{props.line.productName}</p>
        <ProblemAlert problem={action.problem} />
        <FormField label={t('pos.receivingDays.moveSupplier')} htmlFor="move-supplier">
          <SupplierPicker id="move-supplier" value={supplier} onChange={setSupplier} />
        </FormField>
        <DialogFormFooter
          pending={mutations.move.isPending}
          disabled={supplier === null}
          submitLabel={t('pos.receivingDays.moveLine')}
          onCancel={() => props.onClose(null)}
        />
      </form>
    </DialogContent>
  );
}
