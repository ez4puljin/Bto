import { Decimal } from '@tugeel/shared/money';
import { AlertTriangle, ScanBarcode } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams, useSearchParams } from 'react-router';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { FormField } from '@/components/form';
import {
  ChevronHead,
  EmptyState,
  FilterBar,
  LinkRow,
  ListCard,
  ListTable,
  SkeletonRows,
} from '@/components/list';
import { NativeSelect } from '@/components/native-select';
import { PageHeader } from '@/components/page-header';
import { ProblemAlert } from '@/components/problem-alert';
import { StickyActions } from '@/components/sticky-actions';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import type { ColumnSpec } from '@/lib/column-layout';
import { formatUbDateTime } from '@/lib/dayjs';
import { formatQty } from '@/lib/money';
import { problemFromError } from '@/lib/problem';
import { useSetParam } from '@/lib/search-params';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import { cn } from '@/lib/utils';
import { randomUuid } from '@/lib/uuid';
import {
  type TransferCheckDetail,
  type TransferCheckLine,
  type TransferCheckState,
  type TransferCheckSummary,
  useTransferCheck,
  useTransferCheckMutations,
  useTransferChecks,
} from './transfer-checks-api';

// «Хөдөлгөөний тулгалт» (ADR-0375, owner 2026-12-17): every transfer order's part per warehouse
// that reached a hall, checked by the hall's seller by scan, a difference confirmed by the
// warehouse's keeper. The floor organiser sees here what is checked, what waits and what differs.

const STATES: readonly TransferCheckState[] = [
  'NOT_CHECKED',
  'COUNTING',
  'COUNTED',
  'RETURNED',
  'DONE',
];
const QTY_TEXT = /^\d{1,11}(\.\d{1,3})?$/;

const LIST_COLUMNS: readonly ColumnSpec[] = [
  { key: 'date', kind: 'date' },
  { key: 'number', kind: 'number' },
  { key: 'section', kind: 'text', weight: 2 },
  { key: 'route', kind: 'text', weight: 2 },
  { key: 'lines', kind: 'count' },
  { key: 'state', kind: 'status', width: 18 },
  { key: 'chevron', kind: 'chevron' },
];
const LINE_COLUMNS: readonly ColumnSpec[] = [
  { key: 'product', kind: 'text', weight: 3, min: 14 },
  { key: 'ordered', kind: 'qty', width: 8 },
  { key: 'sent', kind: 'qty', width: 8 },
  { key: 'arrived', kind: 'qty', width: 10 },
  { key: 'diff', kind: 'qty', width: 8 },
];

const TONES: Record<TransferCheckState, 'destructive' | 'warning' | 'secondary' | 'success'> = {
  NOT_CHECKED: 'destructive',
  COUNTING: 'warning',
  COUNTED: 'warning',
  RETURNED: 'destructive',
  DONE: 'success',
};

export function CheckStateBadge({ row }: { row: TransferCheckSummary }) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-wrap gap-1">
      <Badge variant={TONES[row.state]}>{t(`inventory.transferChecks.states.${row.state}`)}</Badge>
      {row.shortLines + row.overLines > 0 ? (
        <Badge variant="outline">
          {t('inventory.transferChecks.differs', { n: row.shortLines + row.overLines })}
        </Badge>
      ) : null}
      {row.late ? <Badge variant="destructive">{t('inventory.transferChecks.late')}</Badge> : null}
    </div>
  );
}

/** «Агуулах → Хөдөлгөөний тулгалт»: a day's parts, or today's with every open one. */
export function TransferChecksPage() {
  const { t } = useTranslation();
  const [params] = useSearchParams();
  const setParam = useSetParam();
  const day = params.get('day') ?? '';
  const mine = params.get('mine') === '1';
  const stateParam = params.get('state');
  const state = STATES.find((value) => value === stateParam);
  const checks = useTransferChecks({ day: day || undefined, mine });
  const all = useMemo(() => checks.data ?? [], [checks.data]);
  const rows = state ? all.filter((row) => row.state === state) : all;
  const counts = useMemo(() => {
    const result = new Map<TransferCheckState, number>();
    for (const row of all) result.set(row.state, (result.get(row.state) ?? 0) + 1);
    return result;
  }, [all]);

  return (
    <div>
      <PageHeader
        title={t('inventory.transferChecks.title')}
        description={t('inventory.transferChecks.description')}
      />
      <FilterBar>
        <Input
          type="date"
          aria-label={t('inventory.transferChecks.day')}
          className="w-44"
          value={day}
          onChange={(event) => setParam('day', event.target.value)}
        />
        <NativeSelect
          variant="filter"
          aria-label={t('inventory.status')}
          value={state ?? ''}
          onChange={(event) => setParam('state', event.target.value)}
        >
          <option value="">{t('inventory.transferChecks.allStates')}</option>
          {STATES.map((value) => (
            <option key={value} value={value}>
              {t(`inventory.transferChecks.states.${value}`)} ({counts.get(value) ?? 0})
            </option>
          ))}
        </NativeSelect>
        <Button
          variant={mine ? 'default' : 'outline'}
          size="sm"
          onClick={() => setParam('mine', mine ? '' : '1')}
        >
          {t('inventory.transferChecks.mine')}
        </Button>
      </FilterBar>
      <p className="mb-3 text-sm text-muted-foreground">
        {day
          ? t('inventory.transferChecks.dayHint', { day })
          : t('inventory.transferChecks.openHint')}
      </p>
      <ProblemAlert problem={problemFromError(checks.error)} onRetry={checks.refetch} />
      <ListCard scroll>
        <ListTable columns={LIST_COLUMNS}>
          <TableHeader>
            <TableRow>
              <TableHead>{t('inventory.transferChecks.delivered')}</TableHead>
              <TableHead>{t('inventory.number')}</TableHead>
              <TableHead>{t('inventory.transferChecks.section')}</TableHead>
              <TableHead>{t('inventory.transferChecks.route')}</TableHead>
              <TableHead className="text-right">{t('inventory.transferChecks.checked')}</TableHead>
              <TableHead>{t('inventory.status')}</TableHead>
              <ChevronHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {checks.isPending ? <SkeletonRows columns={7} /> : null}
            {rows.map((row) => {
              const to = `/inventory/transfer-checks/${row.orderId}/${row.warehouseId}`;
              return (
                <LinkRow key={`${row.orderId}-${row.warehouseId}`} to={to}>
                  <TableCell className="font-mono">
                    {formatUbDateTime(Date.parse(row.deliveredAt))}
                  </TableCell>
                  <TableCell className="font-mono">
                    <Link to={to} className="font-medium underline-offset-4 hover:underline">
                      {row.orderNumber ?? row.orderId}
                    </Link>
                    {row.batchId !== null ? (
                      <div className="text-xs text-muted-foreground">
                        {t('inventory.transferChecks.batch', { id: row.batchId })}
                      </div>
                    ) : null}
                  </TableCell>
                  <TableCell className="whitespace-normal">
                    <div>{row.customerName}</div>
                    {row.orderedByName ? (
                      <div className="text-xs text-muted-foreground">{row.orderedByName}</div>
                    ) : null}
                  </TableCell>
                  <TableCell className="whitespace-normal text-sm">
                    {t('inventory.transferChecks.fromTo', {
                      from: row.warehouseName,
                      to: row.hallName,
                    })}
                  </TableCell>
                  <TableCell className="text-right font-mono">
                    {row.countedLines}/{row.lineCount}
                  </TableCell>
                  <TableCell>
                    <CheckStateBadge row={row} />
                  </TableCell>
                </LinkRow>
              );
            })}
          </TableBody>
        </ListTable>
        {!checks.isPending && rows.length === 0 ? (
          <EmptyState icon={ScanBarcode} title={t('inventory.transferChecks.empty')} />
        ) : null}
      </ListCard>
    </div>
  );
}

export function TransferCheckPage() {
  const { t } = useTranslation();
  const params = useParams();
  const orderId = Number.parseInt(params['orderId'] ?? '', 10);
  const warehouseId = Number.parseInt(params['warehouseId'] ?? '', 10);
  const check = useTransferCheck(orderId, warehouseId);
  if (!check.data) {
    return (
      <div>
        <PageHeader title={t('inventory.transferChecks.title')} />
        <ProblemAlert problem={problemFromError(check.error)} onRetry={check.refetch} />
      </div>
    );
  }
  return <TransferCheckView detail={check.data} />;
}

const diffOf = (line: TransferCheckLine, typed: string | null): Decimal | null => {
  const arrived = typed ?? line.arrivedQty;
  if (arrived === null || !QTY_TEXT.test(arrived)) return null;
  return new Decimal(arrived).minus(line.sentQty);
};

function TransferCheckView({ detail }: { detail: TransferCheckDetail }) {
  const { t } = useTranslation();
  const mutations = useTransferCheckMutations();
  const action = useAction();
  const part = { orderId: detail.orderId, warehouseId: detail.warehouseId };
  const initial = useMemo(
    () => Object.fromEntries(detail.lines.map((line) => [line.productId, line.arrivedQty ?? ''])),
    [detail],
  );
  const [values, setValues] = useState<Record<number, string>>(initial);
  useEffect(() => setValues(initial), [initial]);
  const [key, setKey] = useState(randomUuid);
  const [asking, setAsking] = useState<'submit' | 'confirm' | 'return' | null>(null);
  const [note, setNote] = useState('');
  const unchecked = detail.lines.filter((line) => line.arrivedQty === null).length;

  const save = (line: TransferCheckLine) => {
    const typed = (values[line.productId] ?? '').trim();
    if (typed === (line.arrivedQty ?? '')) return;
    if (typed !== '' && !QTY_TEXT.test(typed)) return;
    // Owner 2026-12-17: never more than was sent.
    if (typed !== '' && new Decimal(typed).gt(line.sentQty)) return;
    void action.run(() =>
      mutations.counts.mutateAsync({
        ...part,
        lines: [{ productId: line.productId, qty: typed === '' ? null : typed }],
      }),
    );
  };
  const over = (line: TransferCheckLine) => {
    const typed = (values[line.productId] ?? '').trim();
    return QTY_TEXT.test(typed) && new Decimal(typed).gt(line.sentQty);
  };
  const done = (message: string) => {
    setKey(randomUuid());
    setAsking(null);
    toast.success(message);
  };
  const submit = () =>
    void action.run(async () => {
      const result = await mutations.submit.mutateAsync({ ...part, key });
      done(
        result.state === 'DONE'
          ? t('inventory.transferChecks.closedToast')
          : t('inventory.transferChecks.waitsToast', { name: detail.warehouseName }),
      );
    });
  const confirm = () =>
    void action.run(async () => {
      await mutations.confirm.mutateAsync({ ...part, key, note: note.trim() });
      done(t('inventory.transferChecks.confirmedToast'));
    });
  const sendBack = () =>
    void action.run(async () => {
      await mutations.returnCount.mutateAsync({ ...part, key, reason: note.trim() });
      done(t('inventory.transferChecks.returnedToast'));
    });

  return (
    <div>
      <PageHeader
        title={t('inventory.transferChecks.detailTitle', {
          number: detail.orderNumber ?? detail.orderId,
          warehouse: detail.warehouseName,
        })}
        meta={
          <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
            <CheckStateBadge row={detail} />
            <span>
              {t('inventory.transferChecks.fromTo', {
                from: detail.warehouseName,
                to: detail.hallName,
              })}
            </span>
            <span>{detail.customerName}</span>
            <span>{formatUbDateTime(Date.parse(detail.deliveredAt))}</span>
            {detail.transferNumbers.length > 0 ? (
              <span className="font-mono">{detail.transferNumbers.join(', ')}</span>
            ) : null}
          </div>
        }
      />
      <div className="flex flex-col gap-4">
        {detail.state === 'RETURNED' && detail.returnReason ? (
          <Alert variant="destructive">
            <AlertTriangle />
            <AlertDescription>
              {t('inventory.transferChecks.returnedBecause', { reason: detail.returnReason })}
            </AlertDescription>
          </Alert>
        ) : null}
        <ProblemAlert problem={action.problem} />
        <Card>
          <CardHeader>
            <CardTitle>{t('inventory.transferChecks.linesTitle')}</CardTitle>
            <CardDescription>
              {[
                detail.countedByName
                  ? t('inventory.transferChecks.countedBy', {
                      name: detail.countedByName,
                      at: detail.countedAt ? formatUbDateTime(Date.parse(detail.countedAt)) : '',
                    })
                  : t('inventory.transferChecks.notCounted'),
                detail.confirmedByName
                  ? t('inventory.transferChecks.confirmedBy', {
                      name: detail.confirmedByName,
                      at: detail.confirmedAt
                        ? formatUbDateTime(Date.parse(detail.confirmedAt))
                        : '',
                    })
                  : null,
              ]
                .filter((part): part is string => part !== null)
                .join(' · ')}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <ListTable columns={LINE_COLUMNS}>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('inventory.product')}</TableHead>
                  <TableHead className="text-right">
                    {t('inventory.transferChecks.ordered')}
                  </TableHead>
                  <TableHead className="text-right">{t('inventory.transferChecks.sent')}</TableHead>
                  <TableHead className="text-right">
                    {t('inventory.transferChecks.arrived')}
                  </TableHead>
                  <TableHead className="text-right">{t('inventory.transferChecks.diff')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {detail.lines.map((line) => {
                  const typed = detail.mayCount ? (values[line.productId] ?? '').trim() : null;
                  const diff = diffOf(line, typed === '' ? null : typed);
                  return (
                    <TableRow
                      key={line.productId}
                      className={cn(
                        diff !== null && diff.isNegative() && 'bg-danger-soft',
                        diff !== null && diff.gt(0) && 'bg-warning-soft',
                      )}
                    >
                      <TableCell className="whitespace-normal">
                        <span className="font-mono text-muted-foreground">{line.sku}</span>{' '}
                        {line.name}
                      </TableCell>
                      <TableCell className="text-right font-mono">
                        {formatQty(line.orderedQty)}
                      </TableCell>
                      <TableCell className="text-right font-mono">
                        {t('inventory.qtyWithUnit', {
                          qty: formatQty(line.sentQty),
                          unit: line.unitName,
                        })}
                      </TableCell>
                      <TableCell className="text-right">
                        {detail.mayCount ? (
                          <Input
                            inputMode="decimal"
                            aria-label={`${t('inventory.transferChecks.arrived')}: ${line.name}`}
                            className="ml-auto w-24 text-right font-mono"
                            aria-invalid={over(line) || undefined}
                            title={over(line) ? t('inventory.transferChecks.overSent') : undefined}
                            value={values[line.productId] ?? ''}
                            placeholder={t('inventory.transferChecks.notScanned')}
                            onChange={(event) =>
                              setValues((previous) => ({
                                ...previous,
                                [line.productId]: event.target.value,
                              }))
                            }
                            onBlur={() => save(line)}
                          />
                        ) : (
                          <span className="font-mono">
                            {line.arrivedQty === null
                              ? t('inventory.transferChecks.notScanned')
                              : formatQty(line.arrivedQty)}
                          </span>
                        )}
                      </TableCell>
                      <TableCell
                        className={cn(
                          'text-right font-mono',
                          diff !== null && !diff.isZero() && 'font-semibold text-destructive',
                        )}
                      >
                        {diff === null || diff.isZero()
                          ? '—'
                          : `${diff.gt(0) ? '+' : ''}${formatQty(diff.toFixed())}`}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </ListTable>
            {detail.lines.length === 0 ? (
              <p className="py-4 text-sm text-muted-foreground">
                {t('inventory.transferChecks.noLines')}
              </p>
            ) : null}
          </CardContent>
        </Card>
        {detail.mayCount || detail.mayConfirm ? (
          <StickyActions>
            {detail.mayCount ? (
              <Button onClick={() => setAsking('submit')}>
                {t('inventory.transferChecks.submit')}
              </Button>
            ) : null}
            {detail.mayConfirm ? (
              <>
                <Button
                  onClick={() => {
                    setNote(
                      t('inventory.transferChecks.defaultNote', {
                        number: detail.orderNumber ?? detail.orderId,
                      }),
                    );
                    setAsking('confirm');
                  }}
                >
                  {t('inventory.transferChecks.confirm')}
                </Button>
                <Button
                  variant="outline"
                  onClick={() => {
                    setNote('');
                    setAsking('return');
                  }}
                >
                  {t('inventory.transferChecks.return')}
                </Button>
              </>
            ) : null}
          </StickyActions>
        ) : null}
      </div>
      <ConfirmDialog
        open={asking === 'submit'}
        title={t('inventory.transferChecks.submitTitle')}
        description={
          unchecked > 0
            ? t('inventory.transferChecks.submitUnchecked', { n: unchecked })
            : t('inventory.transferChecks.submitHint')
        }
        confirmLabel={t('inventory.transferChecks.submit')}
        variant="default"
        pending={mutations.submit.isPending}
        problem={action.problem}
        onConfirm={submit}
        onClose={() => setAsking(null)}
      />
      <ConfirmDialog
        open={asking === 'confirm'}
        title={t('inventory.transferChecks.confirmTitle')}
        description={t('inventory.transferChecks.confirmHint', { name: detail.warehouseName })}
        confirmLabel={t('inventory.transferChecks.confirm')}
        variant="default"
        pending={mutations.confirm.isPending}
        disabled={note.trim() === ''}
        problem={action.problem}
        onConfirm={confirm}
        onClose={() => setAsking(null)}
      >
        <FormField label={t('inventory.transferChecks.note')}>
          <Textarea value={note} onChange={(event) => setNote(event.target.value)} rows={2} />
        </FormField>
      </ConfirmDialog>
      <ConfirmDialog
        open={asking === 'return'}
        title={t('inventory.transferChecks.returnTitle')}
        description={t('inventory.transferChecks.returnHint')}
        confirmLabel={t('inventory.transferChecks.return')}
        pending={mutations.returnCount.isPending}
        disabled={note.trim() === ''}
        problem={action.problem}
        onConfirm={sendBack}
        onClose={() => setAsking(null)}
      >
        <FormField label={t('inventory.transferChecks.reason')}>
          <Textarea value={note} onChange={(event) => setNote(event.target.value)} rows={2} />
        </FormField>
      </ConfirmDialog>
    </div>
  );
}
