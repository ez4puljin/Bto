import { Decimal } from '@tugeel/shared/money';
import { TRANSFER_CORRECTION_LIMITS } from '@tugeel/shared/sales';
import { ArrowLeftRight, Search } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { PageHeader } from '@/components/page-header';
import { ProblemAlert } from '@/components/problem-alert';
import { FactChips, PanelSection } from '@/components/record-sheet';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import { formatUbDateTime } from '@/lib/dayjs';
import { formatQty } from '@/lib/money';
import { problemFromError } from '@/lib/problem';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import { cn } from '@/lib/utils';
import { randomUuid } from '@/lib/uuid';
import {
  type TransferCorrectionDetail,
  type TransferCorrectionHistory,
  usePostTransferCorrection,
  useRecentTransferCorrections,
  useTransferCorrectionOrder,
} from './transfer-corrections-api';

const QTY = /^\d{1,11}(\.\d{1,3})?$/;
const keyOf = (transferId: number, productId: number) => `${transferId}:${productId}`;

/**
 * «Хөдөлгөөний засвар» (ADR-0314): a transfer order is called by its document number, the moved
 * quantities are raised or lowered, and the difference is posted as a transfer of its own.
 */
export function TransferCorrectionsPage() {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const number = (params.get('number') ?? '').trim();
  const [typed, setTyped] = useState(number);
  const found = useTransferCorrectionOrder(number);
  const recent = useRecentTransferCorrections();
  const call = (value: string) => {
    const next = value.trim();
    setTyped(next);
    setParams(next === '' ? {} : { number: next }, { replace: true });
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    call(typed);
  };
  const order = found.data?.order ?? null;

  return (
    <div>
      <PageHeader
        title={t('transferCorrections.title')}
        description={t('transferCorrections.description')}
      />
      <div className="flex flex-col gap-5">
        <form className="flex flex-wrap items-end gap-2" onSubmit={submit}>
          <label className="flex min-w-0 grow flex-col gap-1 text-sm sm:max-w-sm">
            <span className="text-muted-foreground">{t('transferCorrections.number')}</span>
            <Input
              autoFocus
              value={typed}
              placeholder={t('transferCorrections.numberHint')}
              onChange={(event) => setTyped(event.target.value)}
            />
          </label>
          <Button type="submit" disabled={typed.trim() === ''}>
            <Search />
            {t('transferCorrections.call')}
          </Button>
        </form>
        <ProblemAlert problem={problemFromError(found.error)} onRetry={found.refetch} />
        {number !== '' && found.isSuccess && order === null ? (
          <p className="rounded-lg bg-warning-soft px-3 py-2 text-sm text-warning">
            {t('transferCorrections.notFound', { number })}
          </p>
        ) : null}
        {order ? (
          <CorrectionBody key={`${order.orderId}:${order.corrections.length}`} order={order} />
        ) : null}
        {number === '' ? (
          <PanelSection title={t('transferCorrections.recent')}>
            <ProblemAlert problem={problemFromError(recent.error)} onRetry={recent.refetch} />
            {recent.data && recent.data.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t('transferCorrections.noRecent')}</p>
            ) : null}
            <HistoryList rows={recent.data ?? []} onOpen={call} />
          </PanelSection>
        ) : null}
      </div>
    </div>
  );
}

function CorrectionBody({ order }: { order: TransferCorrectionDetail }) {
  const { t } = useTranslation();
  const post = usePostTransferCorrection();
  const action = useAction();
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [note, setNote] = useState('');
  const [asking, setAsking] = useState(false);
  const [postKey, setPostKey] = useState(randomUuid);

  const rows = order.transfers.flatMap((transfer) =>
    transfer.lines.map((line) => {
      const key = keyOf(transfer.transferId, line.productId);
      const text = (draft[key] ?? '').trim().replace(',', '.');
      const valid = text === '' || QTY.test(text);
      const next = text !== '' && valid ? new Decimal(text) : null;
      const diff = next === null ? null : next.minus(line.qty);
      return { transfer, line, key, valid, next, diff: diff?.isZero() ? null : diff };
    }),
  );
  const changed = rows.filter((row) => row.diff !== null);
  const invalid = rows.some((row) => !row.valid);
  const blocked = changed.some((row) => row.diff?.isNegative() && row.line.usedBy !== null);
  const ready = changed.length > 0 && !invalid && !blocked && note.trim() !== '';

  const confirm = async () => {
    const ok = await action.run(async () => {
      await post.mutateAsync({
        orderId: order.orderId,
        key: postKey,
        body: {
          note: note.trim(),
          lines: changed.map((row) => ({
            transferId: row.transfer.transferId,
            productId: row.line.productId,
            expectedQty: row.line.qty,
            qty: row.next?.toFixed() ?? row.line.qty,
          })),
        },
      });
      toast.success(t('transferCorrections.posted'));
    });
    if (ok) setAsking(false);
  };

  const facts = [
    {
      label: t('transferCorrections.fields.order'),
      value: (
        <Link
          className="font-mono text-link underline-offset-2 hover:underline"
          to={`/sales/orders/${order.orderId}`}
        >
          {order.orderNumber ?? String(order.orderId)}
        </Link>
      ),
    },
    { label: t('transferCorrections.fields.pipeline'), value: order.pipelineName },
    { label: t('transferCorrections.fields.store'), value: order.destWarehouseName },
    ...(order.deliveredAt
      ? [
          {
            label: t('transferCorrections.fields.movedAt'),
            value: formatUbDateTime(Date.parse(order.deliveredAt)),
          },
        ]
      : []),
  ];

  return (
    <div className="flex flex-col gap-5">
      <FactChips facts={facts} />
      {order.transfers.map((transfer) => (
        <PanelSection
          key={transfer.transferId}
          title={t('transferCorrections.transferTitle', {
            number: transfer.number,
            source: transfer.sourceWarehouseName,
            store: order.destWarehouseName,
          })}
        >
          <div className="overflow-x-auto rounded-lg border border-border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-full">
                    {t('transferCorrections.fields.product')}
                  </TableHead>
                  <TableHead className="text-right">
                    {t('transferCorrections.fields.moved')}
                  </TableHead>
                  <TableHead className="text-right">
                    {t('transferCorrections.fields.now')}
                  </TableHead>
                  <TableHead className="text-right">
                    {t('transferCorrections.fields.correct')}
                  </TableHead>
                  <TableHead>{t('transferCorrections.fields.difference')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows
                  .filter((row) => row.transfer.transferId === transfer.transferId)
                  .map((row) => (
                    <TableRow key={row.key} className={row.diff ? 'bg-muted/40' : ''}>
                      <TableCell className="min-w-48 whitespace-normal">
                        <span className="font-mono text-muted-foreground">{row.line.sku}</span>{' '}
                        {row.line.name}
                        {row.line.usedBy !== null ? (
                          <span className="block text-xs text-warning">
                            {t('transferCorrections.usedBy', { document: row.line.usedBy })}
                          </span>
                        ) : null}
                      </TableCell>
                      <TableCell className="text-right font-mono whitespace-nowrap">
                        {formatQty(row.line.movedQty)} {row.line.unitName}
                      </TableCell>
                      <TableCell className="text-right font-mono whitespace-nowrap">
                        {formatQty(row.line.qty)} {row.line.unitName}
                      </TableCell>
                      <TableCell className="text-right">
                        <Input
                          className={cn(
                            'ml-auto w-28 text-right font-mono',
                            row.valid ? '' : 'border-destructive',
                          )}
                          inputMode="decimal"
                          aria-label={t('transferCorrections.fields.correctOf', {
                            name: row.line.name,
                          })}
                          aria-invalid={!row.valid}
                          placeholder={formatQty(row.line.qty)}
                          value={draft[row.key] ?? ''}
                          onChange={(event) =>
                            setDraft((current) => ({ ...current, [row.key]: event.target.value }))
                          }
                        />
                      </TableCell>
                      <TableCell className="min-w-56 text-sm whitespace-normal">
                        {row.diff === null ? null : row.diff.isNegative() ? (
                          <span
                            className={row.line.usedBy !== null ? 'text-destructive' : undefined}
                          >
                            {t(
                              row.line.usedBy !== null
                                ? 'transferCorrections.lessBlocked'
                                : 'transferCorrections.less',
                              {
                                qty: formatQty(row.diff.negated().toFixed()),
                                unit: row.line.unitName,
                                source: transfer.sourceWarehouseName,
                                store: order.destWarehouseName,
                              },
                            )}
                          </span>
                        ) : (
                          t('transferCorrections.more', {
                            qty: formatQty(row.diff.toFixed()),
                            unit: row.line.unitName,
                            source: transfer.sourceWarehouseName,
                            store: order.destWarehouseName,
                          })
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
              </TableBody>
            </Table>
          </div>
        </PanelSection>
      ))}

      <label className="flex flex-col gap-1 text-sm">
        <span className="text-muted-foreground">{t('transferCorrections.note')}</span>
        <Textarea
          rows={2}
          maxLength={TRANSFER_CORRECTION_LIMITS.maxNote}
          value={note}
          placeholder={t('transferCorrections.noteHint')}
          onChange={(event) => setNote(event.target.value)}
        />
      </label>
      <ProblemAlert problem={asking ? null : action.problem} />
      <div className="flex flex-wrap items-center gap-2 border-t border-border pt-4">
        <span className="text-sm text-muted-foreground">
          {changed.length === 0
            ? t('transferCorrections.nothingChanged')
            : note.trim() === ''
              ? t('transferCorrections.noteRequired')
              : t('transferCorrections.changedCount', { count: changed.length })}
        </span>
        <span className="grow" />
        <Button disabled={!ready} onClick={() => setAsking(true)}>
          <ArrowLeftRight />
          {t('transferCorrections.post')}
        </Button>
      </div>

      {order.corrections.length > 0 ? (
        <PanelSection title={t('transferCorrections.history')}>
          <HistoryList rows={order.corrections} />
        </PanelSection>
      ) : null}

      <ConfirmDialog
        open={asking}
        title={t('transferCorrections.postTitle')}
        description={t('transferCorrections.postHint', { count: changed.length })}
        confirmLabel={t('transferCorrections.post')}
        pending={post.isPending}
        problem={asking ? action.problem : null}
        onConfirm={() => void confirm()}
        onClose={() => {
          setAsking(false);
          setPostKey(randomUuid());
          action.clear();
        }}
      />
    </div>
  );
}

function HistoryList(props: {
  rows: readonly TransferCorrectionHistory[];
  /** Calls the correction's order into the window (the latest corrections' list). */
  onOpen?: (number: string) => void;
}) {
  const { t } = useTranslation();
  const { onOpen } = props;
  return (
    <ul className="flex flex-col gap-3">
      {props.rows.map((row) => (
        <li key={row.id} className="flex flex-col gap-2 rounded-lg border border-border p-3">
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-sm">
            <span className="font-medium">{formatUbDateTime(Date.parse(row.createdAt))}</span>
            <span className="text-muted-foreground">{row.createdByName ?? ''}</span>
            <span className="font-mono">
              {t('transferCorrections.ofTransfer', { number: row.transferNumber })}
            </span>
            {row.returnNumber !== null ? (
              <span className="font-mono">
                {t('transferCorrections.returnDoc', { number: row.returnNumber })}
              </span>
            ) : null}
            {row.extraNumber !== null ? (
              <span className="font-mono">
                {t('transferCorrections.extraDoc', { number: row.extraNumber })}
              </span>
            ) : null}
            <span className="grow" />
            {onOpen && row.orderNumber !== null ? (
              <Button variant="outline" size="sm" onClick={() => onOpen(row.orderNumber ?? '')}>
                {row.orderNumber}
              </Button>
            ) : null}
          </div>
          <p className="text-sm whitespace-pre-wrap">{row.note}</p>
          <ul className="flex flex-col gap-1 text-sm">
            {row.lines.map((line) => (
              <li key={line.productId} className="flex flex-wrap gap-x-2">
                <span className="font-mono text-muted-foreground">{line.sku}</span>
                <span>{line.name}</span>
                <span className="font-mono">
                  {t('transferCorrections.change', {
                    before: formatQty(line.qtyBefore),
                    after: formatQty(line.qtyAfter),
                    unit: line.unitName,
                  })}
                </span>
              </li>
            ))}
          </ul>
        </li>
      ))}
    </ul>
  );
}
