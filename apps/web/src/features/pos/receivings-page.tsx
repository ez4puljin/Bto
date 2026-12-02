import { STORE_RECEIVING_STATUSES } from '@tugeel/shared/inventory';
import { ImageIcon, PackageCheck, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import { useApiClient } from '@/app/api-client-context';
import { ConfirmDialog } from '@/components/confirm-dialog';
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
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import type { ColumnSpec } from '@/lib/column-layout';
import { formatUbDateTime } from '@/lib/dayjs';
import { formatCount, formatQty, formatTugrik } from '@/lib/money';
import { problemFromError } from '@/lib/problem';
import { hrefWithParam, useSetParam } from '@/lib/search-params';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import {
  type StoreReceivingDetail,
  type StoreReceivingStatus,
  useStoreReceiving,
  useStoreReceivingContext,
  useStoreReceivingMutations,
  useStoreReceivings,
} from './receivings-api';

const isStatus = (value: string | null): value is StoreReceivingStatus =>
  STORE_RECEIVING_STATUSES.some((entry) => entry === value);

const STATUS_BADGE: Record<StoreReceivingStatus, 'default' | 'warning' | 'success' | 'outline'> = {
  OPEN: 'default',
  SUBMITTED: 'warning',
  APPROVED: 'success',
  CANCELLED: 'outline',
};

function StatusBadge({ status }: { status: StoreReceivingStatus }) {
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
 * «Бараа хүлээн авалт» (ADR-0271): the supermarket sellers' delivery notes from the staff app; the
 * floor organizer opens one (`?receiving=`), sees its photo and the prices that changed, and
 * approves it into a goods receipt, returns it to the sellers or cancels it.
 */
export function PosReceivingsPage() {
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
      <PageHeader
        title={t('pos.receivings.title')}
        description={t('pos.receivings.description')}
        meta={
          context.data?.mayApprove && waitingCount > 0 ? (
            <Link
              to={hrefWithParam(params, 'status', 'SUBMITTED')}
              className="font-medium text-warning underline-offset-4 hover:underline"
            >
              {t('pos.receivings.waiting', { count: waitingCount })}
            </Link>
          ) : undefined
        }
      />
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
              ? { onClearFilters: () => setParams(new URLSearchParams(), { replace: true }) }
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

function ReceivingPanel(props: {
  receivingId: number | null;
  mayApprove: boolean;
  mayManage: boolean;
  onClose: () => void;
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
          ? [detail.supplierName, formatUbDateTime(Date.parse(detail.createdAt))]
              .filter(Boolean)
              .join(' · ')
          : ''
      }
      badges={detail ? <StatusBadge status={detail.status} /> : null}
    >
      <ProblemAlert problem={problemFromError(entry.error)} onRetry={entry.refetch} />
      {detail ? (
        <ReceivingBody
          detail={detail}
          mayApprove={props.mayApprove}
          mayManage={props.mayManage}
          onClose={props.onClose}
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
}) {
  const { detail } = props;
  const { t } = useTranslation();
  const api = useApiClient();
  const mutations = useStoreReceivingMutations();
  const action = useAction();
  const [asking, setAsking] = useState<'approve' | 'return' | 'cancel' | null>(null);
  const [reason, setReason] = useState('');
  const reviewing = detail.status === 'SUBMITTED' && props.mayApprove;
  const editable = (detail.status === 'OPEN' && (props.mayManage || props.mayApprove)) || reviewing;
  const showPrevious = detail.lines.some((line) => line.previous !== null);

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
        toast.success(t('pos.receivings.approved', { number: approved.receiptNumber ?? '' }));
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
    ...(detail.supplierDocNo
      ? [{ label: t('pos.receivings.fields.docNo'), value: detail.supplierDocNo }]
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
  ];

  return (
    <div className="flex flex-col gap-5">
      <FactChips facts={facts} />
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
        ) : (
          <Badge variant="outline">{t('pos.receivings.noPhoto')}</Badge>
        )}
        {detail.priceChangedCount > 0 ? (
          <Badge variant="warning">
            {t('pos.receivings.priceChangedCount', { count: detail.priceChangedCount })}
          </Badge>
        ) : null}
        <span className="grow" />
        {reviewing ? (
          <>
            <Button variant="outline" onClick={() => setAsking('return')}>
              {t('pos.receivings.return')}
            </Button>
            <Button onClick={() => setAsking('approve')}>{t('pos.receivings.approve')}</Button>
          </>
        ) : null}
        {editable ? (
          <Button variant="ghost" onClick={() => setAsking('cancel')}>
            {t('pos.receivings.cancel')}
          </Button>
        ) : null}
      </div>
      <ProblemAlert problem={asking === null ? action.problem : null} />
      <PanelSection title={t('pos.receivings.fields.lines')}>
        <div className="overflow-x-auto rounded-lg border border-border">
          <Table>
            <TableHeader>
              <TableRow>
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
                {editable ? <TableHead /> : null}
              </TableRow>
            </TableHeader>
            <TableBody>
              {detail.lines.map((line) => (
                <TableRow key={line.id} className={line.priceChanged ? 'bg-warning-soft' : ''}>
                  <TableCell className="min-w-48 whitespace-normal">
                    <span className="font-mono text-muted-foreground">{line.productSku}</span>{' '}
                    {line.productName}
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
                  {editable ? (
                    <TableCell>
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={t('pos.receivings.removeLine')}
                        onClick={() =>
                          void action.run(() =>
                            mutations.deleteLine.mutateAsync({ id: detail.id, lineId: line.id }),
                          )
                        }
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
      </PanelSection>
      <ConfirmDialog
        open={asking !== null}
        title={
          asking === 'approve'
            ? t('pos.receivings.approveTitle')
            : asking === 'return'
              ? t('pos.receivings.returnTitle')
              : t('pos.receivings.cancelTitle')
        }
        description={
          asking === 'approve'
            ? t('pos.receivings.approveHint')
            : asking === 'return'
              ? t('pos.receivings.returnHint')
              : t('pos.receivings.cancelHint')
        }
        confirmLabel={
          asking === 'approve'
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
    </div>
  );
}
