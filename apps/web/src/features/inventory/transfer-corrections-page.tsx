import { Decimal } from '@tugeel/shared/money';
import { TRANSFER_CORRECTION_LIMITS } from '@tugeel/shared/sales';
import { ArrowLeftRight, Minus, Plus, RotateCcw, Search } from 'lucide-react';
import { type FormEvent, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { FilterToggle, SearchField } from '@/components/list';
import { PageHeader } from '@/components/page-header';
import { ProblemAlert } from '@/components/problem-alert';
import { FactChips, PanelSection } from '@/components/record-sheet';
import { Badge } from '@/components/ui/badge';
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
import { formatUbMinute } from '@/lib/dayjs';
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
const CARD = 'rounded-xl border border-border bg-card';
/** A quantity as the field holds it: «10», «25.5». */
const plain = (qty: string) => new Decimal(qty).toFixed();
const signed = (diff: Decimal) =>
  `${diff.isNegative() ? '\u2212' : '+'}${formatQty(diff.abs().toFixed())}`;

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
        <form className={cn(CARD, 'flex flex-wrap items-end gap-2 p-4')} onSubmit={submit}>
          <label className="flex min-w-0 grow flex-col gap-1 text-sm sm:max-w-sm">
            <span className="font-medium">{t('transferCorrections.number')}</span>
            <Input
              autoFocus={number === ''}
              className="font-mono"
              value={typed}
              placeholder={t('transferCorrections.numberHint')}
              onChange={(event) => setTyped(event.target.value)}
            />
          </label>
          <Button type="submit" disabled={typed.trim() === ''}>
            <Search />
            {t('transferCorrections.call')}
          </Button>
          {found.isFetching ? (
            <span className="self-center text-sm text-muted-foreground">
              {t('transferCorrections.calling')}
            </span>
          ) : null}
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
  const noteId = useId();
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [note, setNote] = useState('');
  const [search, setSearch] = useState('');
  const [onlyChanged, setOnlyChanged] = useState(false);
  const [asking, setAsking] = useState(false);
  const [postKey, setPostKey] = useState(randomUuid);

  const rows = order.transfers.flatMap((transfer) =>
    transfer.lines.map((line) => {
      const key = keyOf(transfer.transferId, line.productId);
      const typed = draft[key];
      const text = (typed ?? '').trim().replace(',', '.');
      const valid = typed === undefined || QTY.test(text);
      const next = typed !== undefined && valid ? new Decimal(text) : null;
      const diff = next === null ? null : next.minus(line.qty);
      return { transfer, line, key, typed, valid, next, diff: diff?.isZero() ? null : diff };
    }),
  );
  type Row = (typeof rows)[number];
  const changed = rows.filter((row) => row.diff !== null);
  const invalid = rows.some((row) => !row.valid);
  const blocked = changed.some((row) => row.diff?.isNegative() && row.line.usedBy !== null);
  const ready = changed.length > 0 && !invalid && !blocked && note.trim() !== '';
  const needle = search.trim().toLowerCase();
  const shown = (row: Row) =>
    (!onlyChanged || row.diff !== null || !row.valid) &&
    (needle === '' ||
      row.line.name.toLowerCase().includes(needle) ||
      row.line.sku.toLowerCase().includes(needle));
  const visible = rows.filter(shown);

  const setQty = (key: string, value: string | undefined) =>
    setDraft((current) => {
      const next = { ...current };
      if (value === undefined) delete next[key];
      else next[key] = value;
      return next;
    });
  const step = (row: Row, by: number) => {
    const from = row.next ?? new Decimal(row.line.qty);
    const to = Decimal.max(from.plus(by), 0);
    setQty(row.key, to.equals(row.line.qty) ? undefined : to.toFixed());
  };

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
            value: formatUbMinute(order.deliveredAt),
          },
        ]
      : []),
  ];

  /** What a changed row will move, in words. */
  const movement = (row: Row) => {
    if (row.diff === null) return null;
    const values = {
      qty: formatQty(row.diff.abs().toFixed()),
      unit: row.line.unitName,
      source: row.transfer.sourceWarehouseName,
      store: order.destWarehouseName,
    };
    if (!row.diff.isNegative()) return t('transferCorrections.more', values);
    return t(
      row.line.usedBy !== null ? 'transferCorrections.lessBlocked' : 'transferCorrections.less',
      values,
    );
  };
  const changeList = (
    <ul className="flex flex-col divide-y divide-border">
      {changed.map((row) => {
        const stuck = row.diff?.isNegative() === true && row.line.usedBy !== null;
        return (
          <li key={row.key} className="flex flex-col gap-0.5 py-2 text-sm">
            <span className="flex items-baseline gap-2">
              <span className="min-w-0 grow truncate font-medium">{row.line.name}</span>
              <span className="font-mono whitespace-nowrap">
                {t('transferCorrections.change', {
                  before: formatQty(row.line.qty),
                  after: formatQty(row.next?.toFixed() ?? row.line.qty),
                  unit: row.line.unitName,
                })}
              </span>
            </span>
            <span className={cn('text-xs', stuck ? 'text-destructive' : 'text-muted-foreground')}>
              {movement(row)}
            </span>
          </li>
        );
      })}
    </ul>
  );

  return (
    <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_24rem]">
      <div className="flex min-w-0 flex-col gap-4">
        <FactChips facts={facts} />
        <div className="flex flex-wrap items-center gap-2">
          <SearchField
            value={search}
            placeholder={t('transferCorrections.searchProduct')}
            aria-label={t('transferCorrections.searchProduct')}
            onChange={(event) => setSearch(event.target.value)}
          />
          <FilterToggle
            label={t('transferCorrections.onlyChanged', { count: changed.length })}
            checked={onlyChanged}
            onCheckedChange={setOnlyChanged}
          />
          {visible.length < rows.length ? (
            <span className="text-[0.8125rem] text-muted-foreground">
              {t('transferCorrections.shownCount', { shown: visible.length, count: rows.length })}
            </span>
          ) : null}
        </div>
        {visible.length === 0 ? (
          <p className={cn(CARD, 'px-4 py-6 text-center text-sm text-muted-foreground')}>
            {t('transferCorrections.noMatch')}
          </p>
        ) : null}
        {order.transfers.map((transfer) => {
          const mine = visible.filter((row) => row.transfer.transferId === transfer.transferId);
          if (mine.length === 0) return null;
          return (
            <section key={transfer.transferId} className={cn(CARD, 'overflow-hidden')}>
              <h3 className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-border bg-fill/60 px-4 py-2.5 text-sm">
                <span className="font-mono font-semibold">{transfer.number}</span>
                <span className="text-muted-foreground">
                  {t('transferCorrections.route', {
                    source: transfer.sourceWarehouseName,
                    store: order.destWarehouseName,
                  })}
                </span>
              </h3>
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t('transferCorrections.fields.product')}</TableHead>
                      <TableHead className="text-right">
                        {t('transferCorrections.fields.movedNow')}
                      </TableHead>
                      <TableHead className="text-center">
                        {t('transferCorrections.fields.correct')}
                      </TableHead>
                      <TableHead className="text-right">
                        {t('transferCorrections.fields.diff')}
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {mine.map((row) => {
                      const { line } = row;
                      const stuck = row.diff?.isNegative() === true && line.usedBy !== null;
                      const corrected = !new Decimal(line.movedQty).equals(line.qty);
                      return (
                        <TableRow
                          key={row.key}
                          className={cn(
                            row.diff ? 'bg-info-soft/50 hover:bg-info-soft/50' : '',
                            row.diff ? 'shadow-[inset_3px_0_0_var(--color-primary)]' : '',
                          )}
                        >
                          <TableCell className="min-w-56 whitespace-normal">
                            <span className="block font-medium">{line.name}</span>
                            <span className="font-mono text-xs text-muted-foreground">
                              {line.sku}
                            </span>
                            {line.usedBy !== null ? (
                              <span className="block text-xs text-warning">
                                {t('transferCorrections.usedBy', { document: line.usedBy })}
                              </span>
                            ) : null}
                          </TableCell>
                          <TableCell className="text-right whitespace-nowrap">
                            <span className="font-mono">
                              {formatQty(line.qty)} {line.unitName}
                            </span>
                            {corrected ? (
                              <span className="block text-xs text-muted-foreground">
                                {t('transferCorrections.originally', {
                                  qty: formatQty(line.movedQty),
                                })}
                              </span>
                            ) : null}
                          </TableCell>
                          <TableCell>
                            <div className="flex items-center justify-center gap-1.5">
                              <Button
                                type="button"
                                variant="outline"
                                size="icon-sm"
                                className="touch:size-11"
                                aria-label={t('transferCorrections.decrease', { name: line.name })}
                                disabled={(row.next ?? new Decimal(line.qty)).isZero()}
                                onClick={() => step(row, -1)}
                              >
                                <Minus />
                              </Button>
                              <Input
                                className={cn(
                                  'w-24 text-center font-mono',
                                  row.diff ? 'border-primary font-semibold' : '',
                                  row.valid ? '' : 'border-destructive',
                                )}
                                inputMode="decimal"
                                aria-label={t('transferCorrections.fields.correctOf', {
                                  name: line.name,
                                })}
                                aria-invalid={!row.valid}
                                value={row.typed ?? plain(line.qty)}
                                onFocus={(event) => event.target.select()}
                                onChange={(event) => setQty(row.key, event.target.value)}
                                onBlur={() => {
                                  if (row.typed !== undefined && row.typed.trim() === '')
                                    setQty(row.key, undefined);
                                }}
                              />
                              <Button
                                type="button"
                                variant="outline"
                                size="icon-sm"
                                className="touch:size-11"
                                aria-label={t('transferCorrections.increase', { name: line.name })}
                                onClick={() => step(row, 1)}
                              >
                                <Plus />
                              </Button>
                            </div>
                          </TableCell>
                          <TableCell className="text-right whitespace-nowrap">
                            {row.diff ? (
                              <span className="inline-flex items-center gap-1">
                                <Badge
                                  variant={
                                    stuck
                                      ? 'destructive'
                                      : row.diff.isNegative()
                                        ? 'warning'
                                        : 'success'
                                  }
                                  className="font-mono"
                                >
                                  {signed(row.diff)} {line.unitName}
                                </Badge>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="icon-sm"
                                  aria-label={t('transferCorrections.reset', { name: line.name })}
                                  title={t('transferCorrections.resetHint')}
                                  onClick={() => setQty(row.key, undefined)}
                                >
                                  <RotateCcw />
                                </Button>
                              </span>
                            ) : !row.valid ? (
                              <span className="text-xs text-destructive">
                                {t('transferCorrections.badQty')}
                              </span>
                            ) : (
                              <span className="text-muted-foreground">{'–'}</span>
                            )}
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
            </section>
          );
        })}
      </div>

      <aside
        className={cn(
          CARD,
          'flex flex-col gap-3 p-4 shadow-card xl:sticky xl:top-20 xl:col-start-2 xl:row-span-2 xl:row-start-1',
        )}
        aria-label={t('transferCorrections.summary')}
      >
        <div className="flex items-baseline gap-2">
          <h3 className="grow text-sm font-semibold">{t('transferCorrections.summary')}</h3>
          {changed.length > 0 ? (
            <Badge>{t('transferCorrections.changedShort', { count: changed.length })}</Badge>
          ) : null}
        </div>
        {changed.length === 0 ? (
          <p className="rounded-lg bg-fill px-3 py-4 text-center text-sm text-muted-foreground">
            {t('transferCorrections.summaryEmpty')}
          </p>
        ) : (
          <div className="max-h-64 overflow-y-auto">{changeList}</div>
        )}
        <label htmlFor={noteId} className="flex flex-col gap-1 text-sm">
          <span className="font-medium">
            {t('transferCorrections.note')}{' '}
            <span className="font-normal text-muted-foreground">
              {t('transferCorrections.noteMust')}
            </span>
          </span>
          <Textarea
            id={noteId}
            rows={3}
            maxLength={TRANSFER_CORRECTION_LIMITS.maxNote}
            value={note}
            placeholder={t('transferCorrections.noteHint')}
            onChange={(event) => setNote(event.target.value)}
          />
        </label>
        <ProblemAlert problem={asking ? null : action.problem} />
        <Button disabled={!ready} onClick={() => setAsking(true)}>
          <ArrowLeftRight />
          {t('transferCorrections.post')}
        </Button>
        <p
          className={cn(
            'text-xs',
            blocked || invalid ? 'text-destructive' : 'text-muted-foreground',
          )}
        >
          {invalid
            ? t('transferCorrections.badQtyHint')
            : blocked
              ? t('transferCorrections.blockedHint')
              : changed.length === 0
                ? t('transferCorrections.nothingChanged')
                : note.trim() === ''
                  ? t('transferCorrections.noteRequired')
                  : t('transferCorrections.keeps')}
        </p>
      </aside>

      {order.corrections.length > 0 ? (
        <div className="min-w-0 xl:col-start-1">
          <PanelSection title={t('transferCorrections.history')}>
            <HistoryList rows={order.corrections} />
          </PanelSection>
        </div>
      ) : null}

      <ConfirmDialog
        open={asking}
        variant="default"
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
      >
        <div className="max-h-60 overflow-y-auto rounded-lg border border-border px-3">
          {changeList}
        </div>
        <p className="text-sm">
          <span className="text-muted-foreground">{t('transferCorrections.note')}: </span>
          {note.trim()}
        </p>
      </ConfirmDialog>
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
        <li key={row.id} className={cn(CARD, 'flex flex-col gap-2 p-4')}>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
            <span className="font-mono font-semibold">{row.transferNumber}</span>
            {row.returnNumber !== null ? (
              <Badge variant="warning" className="font-mono">
                {t('transferCorrections.returnDoc', { number: row.returnNumber })}
              </Badge>
            ) : null}
            {row.extraNumber !== null ? (
              <Badge variant="success" className="font-mono">
                {t('transferCorrections.extraDoc', { number: row.extraNumber })}
              </Badge>
            ) : null}
            <span className="grow" />
            <span className="text-[0.8125rem] text-muted-foreground">
              {[formatUbMinute(row.createdAt), row.createdByName].filter(Boolean).join(' · ')}
            </span>
            {onOpen && row.orderNumber !== null ? (
              <Button variant="outline" size="sm" onClick={() => onOpen(row.orderNumber ?? '')}>
                <Search />
                {row.orderNumber}
              </Button>
            ) : null}
          </div>
          <p className="text-sm whitespace-pre-wrap text-muted-foreground">{row.note}</p>
          <ul className="flex flex-col gap-1 text-sm">
            {row.lines.map((line) => (
              <li key={line.productId} className="flex flex-wrap items-baseline gap-x-2">
                <span>{line.name}</span>
                <span className="font-mono text-xs text-muted-foreground">{line.sku}</span>
                <span className="grow" />
                <span className="font-mono whitespace-nowrap">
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
