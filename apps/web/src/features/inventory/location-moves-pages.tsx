import { Decimal } from '@tugeel/shared/money';
import { ArrowRight, Check, Clock, Plus, Shuffle, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { useHasPermission } from '@/app/auth-context';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { FormField } from '@/components/form';
import {
  ChevronHead,
  EmptyState,
  FilterBar,
  LinkRow,
  ListCard,
  ListTable,
  LoadMore,
  RowAction,
  RowActions,
  SkeletonRows,
} from '@/components/list';
import { NativeSelect } from '@/components/native-select';
import { PageHeader } from '@/components/page-header';
import { ProblemAlert } from '@/components/problem-alert';
import { StickyActions } from '@/components/sticky-actions';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import type { ProductSummary } from '@/features/catalog/api';
import type { ColumnSpec } from '@/lib/column-layout';
import { formatUbDateTime } from '@/lib/dayjs';
import { formatQty } from '@/lib/money';
import { problemFromError } from '@/lib/problem';
import { useSetParam } from '@/lib/search-params';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import { cn } from '@/lib/utils';
import { randomUuid } from '@/lib/uuid';
import { useProductLocations, useProductStock } from './api';
import {
  type LocationMoveDetail,
  type LocationMoveLine,
  type LocationMoveSide,
  type LocationMoveSignoff,
  type LocationMoveStage,
  type LocationMoveStatus,
  useLocationMove,
  useLocationMoveLocations,
  useLocationMoveMutations,
  useLocationMoves,
} from './location-moves-api';
import { ProductSearch } from './shared';

// «Хөдөлгөөн» (ADR-0371, owner 2026-12-16): goods already moved between locations, written down
// line by line with each line's own source and destination; the keepers of the locations goods
// left and the sellers of the locations they reached confirm their quantities, in any order, and
// the stock moves once both sides agree on every line. No shelf anywhere.

const STATUSES: readonly LocationMoveStatus[] = ['DRAFT', 'SENT', 'POSTED', 'CANCELLED'];
const QTY_TEXT = /^\d{1,11}(\.\d{1,3})?$/;

const LIST_COLUMNS: readonly ColumnSpec[] = [
  { key: 'number', kind: 'number' },
  { key: 'date', kind: 'date' },
  { key: 'locations', kind: 'text', weight: 3 },
  { key: 'lines', kind: 'count' },
  { key: 'stage', kind: 'status', width: 18 },
  { key: 'chevron', kind: 'chevron' },
];
const LINE_COLUMNS: readonly ColumnSpec[] = [
  { key: 'product', kind: 'text', weight: 3, min: 14 },
  { key: 'route', kind: 'text', weight: 2, min: 12 },
  { key: 'qty', kind: 'qty', width: 8 },
  { key: 'sent', kind: 'qty', width: 8 },
  { key: 'received', kind: 'qty', width: 8 },
  { key: 'actions', kind: 'actions', actions: 1 },
];
const CONFIRM_COLUMNS: readonly ColumnSpec[] = [
  { key: 'product', kind: 'text', weight: 3, min: 14 },
  { key: 'route', kind: 'text', weight: 2, min: 12 },
  { key: 'qty', kind: 'qty', width: 8 },
  { key: 'other', kind: 'qty', width: 9 },
  { key: 'mine', kind: 'qty', width: 9 },
];

/** The owner's step names, with the progress of the side that is confirming. */
export function StageBadge(props: {
  stage: LocationMoveStage;
  sources: { confirmed: number; total: number };
  dests: { confirmed: number; total: number };
}) {
  const { t } = useTranslation();
  const { stage } = props;
  const variant =
    stage === 'POSTED'
      ? 'success'
      : stage === 'CANCELLED'
        ? 'outline'
        : stage === 'DRAFT'
          ? 'secondary'
          : 'warning';
  const progress = stage === 'SOURCES' ? props.sources : stage === 'DESTS' ? props.dests : null;
  return (
    <Badge variant={variant}>
      {t(`inventory.locationMoves.stages.${stage}`)}
      {progress ? ` ${progress.confirmed}/${progress.total}` : ''}
    </Badge>
  );
}

/** «Агуулах → Хөдөлгөөн»: every move, newest first; «Миний батлах» the ones waiting for me. */
export function LocationMovesPage() {
  const { t } = useTranslation();
  const canManage = useHasPermission('inventory.transfers.manage');
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const setParam = useSetParam();
  const statusParam = params.get('status');
  const status = STATUSES.find((value) => value === statusParam);
  const mine = params.get('mine') === '1';
  const moves = useLocationMoves({ status, mine });
  const rows = moves.data?.pages.flatMap((page) => page.data) ?? [];
  const mutations = useLocationMoveMutations();
  const action = useAction();
  const [key] = useState(randomUuid);

  const create = () =>
    void action.run(async () => {
      const created = await mutations.create.mutateAsync({ key });
      void navigate(`/inventory/location-moves/${created.id}`);
    });

  return (
    <div>
      <PageHeader
        title={t('inventory.locationMoves.title')}
        description={t('inventory.locationMoves.description')}
        actions={
          canManage ? (
            <Button onClick={create} disabled={mutations.create.isPending}>
              <Plus />
              {t('inventory.locationMoves.new')}
            </Button>
          ) : null
        }
      />
      <ProblemAlert problem={action.problem} />
      <FilterBar>
        <NativeSelect
          variant="filter"
          aria-label={t('inventory.status')}
          value={status ?? ''}
          onChange={(event) => setParam('status', event.target.value)}
        >
          <option value="">{t('inventory.locationMoves.allStatuses')}</option>
          {STATUSES.map((value) => (
            <option key={value} value={value}>
              {t(`inventory.locationMoves.statuses.${value}`)}
            </option>
          ))}
        </NativeSelect>
        <Button
          variant={mine ? 'default' : 'outline'}
          size="sm"
          onClick={() => setParam('mine', mine ? '' : '1')}
        >
          {t('inventory.locationMoves.waitingForMe')}
        </Button>
      </FilterBar>
      <ProblemAlert problem={problemFromError(moves.error)} onRetry={moves.refetch} />
      <ListCard scroll>
        <ListTable columns={LIST_COLUMNS}>
          <TableHeader>
            <TableRow>
              <TableHead>{t('inventory.number')}</TableHead>
              <TableHead>{t('inventory.locationMoves.date')}</TableHead>
              <TableHead>{t('inventory.locationMoves.locations')}</TableHead>
              <TableHead className="text-right">{t('inventory.lines')}</TableHead>
              <TableHead>{t('inventory.status')}</TableHead>
              <ChevronHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {moves.isPending ? <SkeletonRows columns={6} /> : null}
            {rows.map((row) => (
              <LinkRow key={row.id} to={`/inventory/location-moves/${row.id}`}>
                <TableCell className="font-mono">
                  <Link
                    to={`/inventory/location-moves/${row.id}`}
                    className="font-medium underline-offset-4 hover:underline"
                  >
                    {row.number ?? t('inventory.draftNo', { id: row.id })}
                  </Link>
                </TableCell>
                <TableCell className="font-mono">
                  {formatUbDateTime(Date.parse(row.createdAt))}
                </TableCell>
                <TableCell className="whitespace-normal">{row.warehouseNames.join(', ')}</TableCell>
                <TableCell className="text-right font-mono">{row.lineCount}</TableCell>
                <TableCell>
                  <div className="flex flex-wrap gap-1">
                    <StageBadge stage={row.stage} sources={row.sources} dests={row.dests} />
                    {row.waitingForMe ? (
                      <Badge variant="destructive">{t('inventory.locationMoves.yourTurn')}</Badge>
                    ) : null}
                  </div>
                  {row.cancelReason ? (
                    <div className="mt-1 text-xs whitespace-normal text-muted-foreground">
                      {row.cancelReason}
                    </div>
                  ) : null}
                </TableCell>
              </LinkRow>
            ))}
          </TableBody>
        </ListTable>
        {!moves.isPending && rows.length === 0 ? (
          <EmptyState icon={Shuffle} title={t('inventory.locationMoves.empty')} />
        ) : null}
        <LoadMore query={moves} />
      </ListCard>
    </div>
  );
}

export function LocationMovePage() {
  const { t } = useTranslation();
  const params = useParams();
  const id = Number.parseInt(params['id'] ?? '', 10);
  const move = useLocationMove(id);
  const detail = move.data;
  if (!detail) {
    return (
      <div>
        <PageHeader title={t('inventory.locationMoves.title')} />
        <ProblemAlert problem={problemFromError(move.error)} onRetry={move.refetch} />
      </div>
    );
  }
  return <LocationMoveView detail={detail} />;
}

function LocationMoveView({ detail }: { detail: LocationMoveDetail }) {
  const { t } = useTranslation();
  const canManage = useHasPermission('inventory.transfers.manage');
  const draft = detail.status === 'DRAFT';
  const sent = detail.status === 'SENT';
  const mineToConfirm = sent ? detail.signoffs.filter((row) => row.mine) : [];
  return (
    <div>
      <PageHeader
        title={detail.number ?? t('inventory.draftNo', { id: detail.id })}
        meta={
          <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
            <StageBadge stage={detail.stage} sources={detail.sources} dests={detail.dests} />
            <span>
              {t('inventory.locationMoves.createdBy', {
                name: detail.createdByName ?? t('common.none'),
                at: formatUbDateTime(Date.parse(detail.createdAt)),
              })}
            </span>
          </div>
        }
      />
      <div className="flex flex-col gap-4">
        {detail.status === 'CANCELLED' ? <CancelledCard detail={detail} /> : null}
        {detail.status !== 'DRAFT' && detail.signoffs.length > 0 ? (
          <SignoffsCard detail={detail} />
        ) : null}
        {mineToConfirm.map((signoff) => (
          <ConfirmCard
            key={`${signoff.side}-${signoff.warehouseId}`}
            detail={detail}
            signoff={signoff}
          />
        ))}
        {draft && canManage ? <AddLineCard detail={detail} /> : null}
        <LinesCard detail={detail} editable={draft && canManage} />
        {(canManage && (draft || sent)) || detail.canCancel ? (
          <MoveActions detail={detail} />
        ) : null}
      </div>
    </div>
  );
}

/** Why the move was cancelled, who did it and when, and whether its goods went back (ADR-0425). */
function CancelledCard({ detail }: { detail: LocationMoveDetail }) {
  const { t } = useTranslation();
  return (
    <Card className="ring-2 ring-destructive/40">
      <CardHeader>
        <CardTitle>{t('inventory.locationMoves.cancelledTitle')}</CardTitle>
        <CardDescription>
          {t('inventory.locationMoves.cancelledBy', {
            name: detail.cancelledByName ?? t('common.none'),
            at: detail.cancelledAt
              ? formatUbDateTime(Date.parse(detail.cancelledAt))
              : t('common.none'),
          })}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-1 text-sm">
        <p className="whitespace-pre-wrap">
          <span className="text-muted-foreground">
            {t('inventory.locationMoves.cancelReasonLabel')}
          </span>{' '}
          {detail.cancelReason ?? t('common.none')}
        </p>
        {detail.lines.some((line) => line.transferId !== null) ? (
          <p>{t('inventory.locationMoves.cancelledReturned')}</p>
        ) : null}
      </CardContent>
    </Card>
  );
}

/** Which locations of each side have confirmed, and who; the ones still waiting stand out. */
function SignoffsCard({ detail }: { detail: LocationMoveDetail }) {
  const { t } = useTranslation();
  const side = (which: LocationMoveSide) => detail.signoffs.filter((row) => row.side === which);
  const column = (which: LocationMoveSide, title: string) => {
    const rows = side(which);
    const done = rows.filter((row) => row.confirmedAt !== null).length;
    return (
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <div className="text-sm font-medium">
          {title}{' '}
          <span className="font-mono text-muted-foreground">
            {done}/{rows.length}
          </span>
        </div>
        <ul className="flex flex-col gap-1.5">
          {rows.map((row) => (
            <li
              key={row.warehouseId}
              className={cn(
                'flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm',
                row.confirmedAt ? 'bg-success-soft' : 'bg-warning-soft',
              )}
            >
              {row.confirmedAt ? (
                <Check className="size-4 text-success" />
              ) : (
                <Clock className="size-4 text-warning" />
              )}
              <span className="font-medium">{row.warehouseName}</span>
              <span className="ml-auto text-xs text-muted-foreground">
                {row.confirmedAt
                  ? t('inventory.locationMoves.confirmedBy', {
                      name: row.confirmedByName ?? '',
                      at: formatUbDateTime(Date.parse(row.confirmedAt)),
                    })
                  : t('inventory.locationMoves.notConfirmed')}
              </span>
            </li>
          ))}
        </ul>
      </div>
    );
  };
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('inventory.locationMoves.signoffsTitle')}</CardTitle>
        {detail.status === 'SENT' ? (
          <CardDescription>{t('inventory.locationMoves.signoffsHint')}</CardDescription>
        ) : null}
      </CardHeader>
      <CardContent className="flex flex-col gap-4 @2xl:flex-row">
        {column('SOURCE', t('inventory.locationMoves.sourceSide'))}
        {column('DEST', t('inventory.locationMoves.destSide'))}
      </CardContent>
    </Card>
  );
}

/** What one of my locations confirms: each of its lines' quantity, checked and confirmed. */
function ConfirmCard({
  detail,
  signoff,
}: {
  detail: LocationMoveDetail;
  signoff: LocationMoveSignoff;
}) {
  const { t } = useTranslation();
  const mutations = useLocationMoveMutations();
  const action = useAction();
  const source = signoff.side === 'SOURCE';
  const lines = linesOf(detail, signoff);
  const otherOf = (line: LocationMoveLine) => (source ? line.receivedQty : line.sentQty);
  // Filled again whenever the move is read again: the other side's numbers or my own changed.
  const initial = useMemo(() => initialValues(detail, signoff), [detail, signoff]);
  const [values, setValues] = useState<Record<number, string>>(initial);
  useEffect(() => setValues(initial), [initial]);
  const invalid = lines.filter((line) => !QTY_TEXT.test((values[line.id] ?? '').trim())).length;
  const [key, setKey] = useState(randomUuid);
  const confirmed = signoff.confirmedAt !== null;

  const confirm = () =>
    void action.run(async () => {
      const result = await mutations.confirm.mutateAsync({
        id: detail.id,
        key,
        warehouseId: signoff.warehouseId,
        side: signoff.side,
        lines: lines.map((line) => ({
          lineId: line.id,
          qty: (values[line.id] ?? '').trim(),
        })),
      });
      setKey(randomUuid());
      toast.success(
        result.status === 'POSTED'
          ? t('inventory.locationMoves.postedToast')
          : t('inventory.locationMoves.confirmedToast', { name: signoff.warehouseName }),
      );
    });
  const withdraw = () =>
    void action.run(async () => {
      await mutations.withdraw.mutateAsync({
        id: detail.id,
        warehouseId: signoff.warehouseId,
        side: signoff.side,
      });
    });

  return (
    <Card className={cn(!confirmed && 'ring-2 ring-warning')}>
      <CardHeader>
        <CardTitle>
          {t(
            source
              ? 'inventory.locationMoves.confirmSourceTitle'
              : 'inventory.locationMoves.confirmDestTitle',
            { name: signoff.warehouseName },
          )}
        </CardTitle>
        <CardDescription>
          {confirmed
            ? t('inventory.locationMoves.alreadyConfirmed')
            : t(
                source
                  ? 'inventory.locationMoves.confirmSourceHint'
                  : 'inventory.locationMoves.confirmDestHint',
              )}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <ProblemAlert problem={action.problem} />
        <ListTable columns={CONFIRM_COLUMNS}>
          <TableHeader>
            <TableRow>
              <TableHead>{t('inventory.product')}</TableHead>
              <TableHead>{t('inventory.locationMoves.route')}</TableHead>
              <TableHead className="text-right">{t('inventory.locationMoves.written')}</TableHead>
              <TableHead className="text-right">
                {t(
                  source
                    ? 'inventory.locationMoves.receivedQty'
                    : 'inventory.locationMoves.sentQty',
                )}
              </TableHead>
              <TableHead className="text-right">
                {t(
                  source
                    ? 'inventory.locationMoves.mySentQty'
                    : 'inventory.locationMoves.myReceivedQty',
                )}
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {lines.map((line) => {
              const other = otherOf(line);
              const typed = (values[line.id] ?? '').trim();
              const differs =
                other !== null && QTY_TEXT.test(typed) && !new Decimal(typed).eq(other);
              return (
                <TableRow key={line.id}>
                  <TableCell className="whitespace-normal">
                    <span className="font-mono text-muted-foreground">{line.productSku}</span>{' '}
                    {line.productName}
                  </TableCell>
                  <TableCell className="whitespace-normal text-sm">
                    <Route line={line} />
                  </TableCell>
                  <TableCell className="text-right font-mono">
                    {t('inventory.qtyWithUnit', { qty: formatQty(line.qty), unit: line.unitName })}
                  </TableCell>
                  <TableCell
                    className={cn(
                      'text-right font-mono',
                      differs && 'font-semibold text-destructive',
                    )}
                  >
                    {other === null ? t('common.none') : formatQty(other)}
                  </TableCell>
                  <TableCell className="text-right">
                    <Input
                      inputMode="decimal"
                      aria-label={`${t('inventory.locationMoves.myQty')}: ${line.productName}`}
                      aria-invalid={!QTY_TEXT.test(typed)}
                      className={cn(
                        'ml-auto w-24 text-right font-mono',
                        differs && 'border-destructive',
                      )}
                      value={values[line.id] ?? ''}
                      onChange={(event) =>
                        setValues((previous) => ({ ...previous, [line.id]: event.target.value }))
                      }
                    />
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </ListTable>
        <div className="flex flex-wrap items-center justify-end gap-2">
          {invalid > 0 ? (
            <span className="mr-auto text-sm text-warning">
              {t('inventory.locationMoves.invalidQty', { count: invalid })}
            </span>
          ) : null}
          {confirmed ? (
            <Button variant="ghost" onClick={withdraw} disabled={mutations.withdraw.isPending}>
              {t('inventory.locationMoves.withdraw')}
            </Button>
          ) : null}
          <Button onClick={confirm} disabled={invalid > 0 || mutations.confirm.isPending}>
            <Check />
            {confirmed
              ? t('inventory.locationMoves.confirmAgain')
              : t('inventory.locationMoves.confirm')}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

/** The lines one location confirms on its side. */
function linesOf(detail: LocationMoveDetail, signoff: LocationMoveSignoff): LocationMoveLine[] {
  return detail.lines.filter((line) =>
    signoff.side === 'SOURCE'
      ? line.sourceWarehouseId === signoff.warehouseId
      : line.destWarehouseId === signoff.warehouseId,
  );
}

/** My last confirmed number, else the other side's, else what was written. */
function initialValues(
  detail: LocationMoveDetail,
  signoff: LocationMoveSignoff,
): Record<number, string> {
  const source = signoff.side === 'SOURCE';
  return Object.fromEntries(
    linesOf(detail, signoff).map((line) => {
      const own = source ? line.sentQty : line.receivedQty;
      const other = source ? line.receivedQty : line.sentQty;
      return [line.id, new Decimal(own ?? other ?? line.qty).toFixed()];
    }),
  );
}

function Route({ line }: { line: LocationMoveLine }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      {line.sourceWarehouseName}
      <ArrowRight className="size-3.5 text-muted-foreground" />
      {line.destWarehouseName}
    </span>
  );
}

/** A draft's line: product, from where, to where, how many (the product's base unit). */
function AddLineCard({ detail }: { detail: LocationMoveDetail }) {
  const { t } = useTranslation();
  const locations = useLocationMoveLocations();
  const mutations = useLocationMoveMutations();
  const action = useAction();
  const [product, setProduct] = useState<ProductSummary | null>(null);
  const last = detail.lines[detail.lines.length - 1];
  const [source, setSource] = useState<number | undefined>(last?.sourceWarehouseId);
  const [dest, setDest] = useState<number | undefined>(last?.destWarehouseId);
  const [qty, setQty] = useState('');
  const homes = useProductLocations(product?.id ?? 0, product !== null);
  const stock = useProductStock(product?.id ?? 0, product !== null);
  const home = homes.data?.find((row) => row.isHome);
  const homeName = locations.data?.find((row) => row.id === home?.warehouseId)?.name ?? null;
  const onHandAt = (warehouseId: number | undefined) =>
    warehouseId === undefined
      ? null
      : (stock.data?.warehouses.find((row) => row.warehouseId === warehouseId)?.onHand ?? '0');
  const valid =
    product !== null &&
    source !== undefined &&
    dest !== undefined &&
    source !== dest &&
    QTY_TEXT.test(qty.trim()) &&
    new Decimal(qty.trim()).gt(0);

  const add = () =>
    void action.run(async () => {
      if (!product || source === undefined || dest === undefined) return;
      await mutations.addLine.mutateAsync({
        id: detail.id,
        line: {
          productId: product.id,
          sourceWarehouseId: source,
          destWarehouseId: dest,
          qty: qty.trim(),
        },
      });
      setProduct(null);
      setQty('');
    });

  const select = (
    id: string,
    value: number | undefined,
    onChange: (id: number | undefined) => void,
  ) => (
    <NativeSelect
      id={id}
      value={value ?? ''}
      onChange={(event) =>
        onChange(event.target.value ? Number.parseInt(event.target.value, 10) : undefined)
      }
    >
      <option value="">{t('inventory.locationMoves.pickLocation')}</option>
      {(locations.data ?? []).map((row) => (
        <option key={row.id} value={row.id}>
          {row.name}
        </option>
      ))}
    </NativeSelect>
  );

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('inventory.locationMoves.addTitle')}</CardTitle>
        <CardDescription>{t('inventory.locationMoves.addHint')}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <ProblemAlert problem={action.problem} />
        {product ? (
          <div className="flex flex-wrap items-center gap-2 rounded-lg bg-fill px-3 py-2 text-sm">
            <span className="font-mono text-muted-foreground">{product.sku}</span>
            <span className="font-medium">{product.name}</span>
            <span className="text-muted-foreground">
              {t('inventory.locationMoves.home', { name: homeName ?? t('common.none') })}
            </span>
            <Button variant="ghost" size="sm" className="ml-auto" onClick={() => setProduct(null)}>
              {t('inventory.locationMoves.changeProduct')}
            </Button>
          </div>
        ) : (
          <ProductSearch
            autoFocus
            pickLabel={t('inventory.locationMoves.pick')}
            onPick={(picked) => {
              setProduct(picked);
              action.clear();
            }}
          />
        )}
        {product ? (
          <div className="grid gap-3 @xl:grid-cols-[1fr_1fr_8rem_auto] @xl:items-end">
            <FormField
              label={t('inventory.locationMoves.from')}
              htmlFor="move-from"
              hint={
                source === undefined
                  ? undefined
                  : t('inventory.locationMoves.onHandThere', {
                      qty: formatQty(onHandAt(source) ?? '0'),
                      unit: product.baseUnit.uomName,
                    })
              }
            >
              {select('move-from', source, setSource)}
            </FormField>
            <FormField label={t('inventory.locationMoves.to')} htmlFor="move-to">
              {select('move-to', dest, setDest)}
            </FormField>
            <FormField
              label={t('inventory.locationMoves.qtyIn', { unit: product.baseUnit.uomName })}
              htmlFor="move-qty"
            >
              <Input
                id="move-qty"
                inputMode="decimal"
                className="text-right font-mono"
                value={qty}
                onChange={(event) => setQty(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && valid) add();
                }}
              />
            </FormField>
            <Button onClick={add} disabled={!valid || mutations.addLine.isPending}>
              <Plus />
              {t('inventory.locationMoves.addLine')}
            </Button>
          </div>
        ) : null}
        {product && source !== undefined && source === dest ? (
          <span className="text-sm text-warning">{t('inventory.locationMoves.sameLocation')}</span>
        ) : null}
      </CardContent>
    </Card>
  );
}

function LinesCard({ detail, editable }: { detail: LocationMoveDetail; editable: boolean }) {
  const { t } = useTranslation();
  const mutations = useLocationMoveMutations();
  const action = useAction();
  const remove = (lineId: number) =>
    void action.run(() => mutations.removeLine.mutateAsync({ lineId }));
  const cell = (value: string | null, mismatch: boolean) => (
    <TableCell className={cn('text-right font-mono', mismatch && 'font-semibold text-destructive')}>
      {value === null ? t('common.none') : formatQty(value)}
    </TableCell>
  );
  return (
    <ListCard>
      <ProblemAlert problem={action.problem} />
      <ListTable columns={LINE_COLUMNS}>
        <TableHeader>
          <TableRow>
            <TableHead>{t('inventory.product')}</TableHead>
            <TableHead>{t('inventory.locationMoves.route')}</TableHead>
            <TableHead className="text-right">{t('inventory.locationMoves.written')}</TableHead>
            <TableHead className="text-right">{t('inventory.locationMoves.sentQty')}</TableHead>
            <TableHead className="text-right">{t('inventory.locationMoves.receivedQty')}</TableHead>
            <TableHead />
          </TableRow>
        </TableHeader>
        <TableBody>
          {detail.lines.map((line) => (
            <TableRow key={line.id} className={cn(line.mismatch && 'bg-danger-soft')}>
              <TableCell className="whitespace-normal">
                <span className="font-mono text-muted-foreground">{line.productSku}</span>{' '}
                {line.productName}
                <div className="text-xs text-muted-foreground">
                  {t('inventory.locationMoves.home', {
                    name: line.homeWarehouseName ?? t('common.none'),
                  })}
                  {line.transferNumber ? (
                    <>
                      {' · '}
                      <Link
                        to={`/inventory/transfers/${line.transferId}`}
                        className="underline-offset-4 hover:underline"
                      >
                        {line.transferNumber}
                      </Link>
                    </>
                  ) : null}
                </div>
              </TableCell>
              <TableCell className="whitespace-normal text-sm">
                <Route line={line} />
              </TableCell>
              <TableCell className="text-right font-mono">
                {t('inventory.qtyWithUnit', { qty: formatQty(line.qty), unit: line.unitName })}
              </TableCell>
              {cell(line.sentQty, line.mismatch)}
              {cell(line.receivedQty, line.mismatch)}
              <TableCell>
                {editable ? (
                  <RowActions>
                    <RowAction
                      icon={Trash2}
                      label={t('inventory.locationMoves.removeLine', { name: line.productName })}
                      onClick={() => remove(line.id)}
                    />
                  </RowActions>
                ) : null}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </ListTable>
      {detail.lines.length === 0 ? (
        <EmptyState icon={Shuffle} title={t('inventory.locationMoves.noLines')} />
      ) : null}
    </ListCard>
  );
}

function MoveActions({ detail }: { detail: LocationMoveDetail }) {
  const { t } = useTranslation();
  const mutations = useLocationMoveMutations();
  const action = useAction();
  const [cancelling, setCancelling] = useState(false);
  const [reason, setReason] = useState('');
  const draft = detail.status === 'DRAFT';
  const posted = detail.status === 'POSTED';
  const mismatches = detail.lines.filter((line) => line.mismatch).length;
  const send = () =>
    void action.run(async () => {
      const result = await mutations.send.mutateAsync({ id: detail.id });
      toast.success(t('inventory.locationMoves.sentToast', { number: result.number ?? '' }));
    });
  const reopen = () => void action.run(() => mutations.reopen.mutateAsync({ id: detail.id }));
  const cancel = () =>
    void action.run(async () => {
      await mutations.cancel.mutateAsync({ id: detail.id, reason: reason.trim() });
      setCancelling(false);
      toast.success(
        t(
          posted
            ? 'inventory.locationMoves.cancelledPostedToast'
            : 'inventory.locationMoves.cancelledToast',
        ),
      );
    });
  return (
    <>
      <ProblemAlert problem={cancelling ? null : action.problem} />
      <StickyActions
        summary={
          mismatches > 0 ? (
            <span className="text-destructive">
              {t('inventory.locationMoves.mismatches', { count: mismatches })}
            </span>
          ) : (
            t('inventory.linesCount', { count: detail.lines.length })
          )
        }
      >
        <Button
          variant={posted ? 'destructive' : 'ghost'}
          onClick={() => {
            action.clear();
            setCancelling(true);
          }}
        >
          {t('inventory.locationMoves.cancel')}
        </Button>
        {draft ? (
          <Button onClick={send} disabled={detail.lines.length === 0 || mutations.send.isPending}>
            {t('inventory.locationMoves.send')}
          </Button>
        ) : posted ? null : (
          <Button variant="outline" onClick={reopen} disabled={mutations.reopen.isPending}>
            {t('inventory.locationMoves.reopen')}
          </Button>
        )}
      </StickyActions>
      <ConfirmDialog
        open={cancelling}
        title={t('inventory.locationMoves.cancelTitle')}
        {...(posted ? { description: t('inventory.locationMoves.cancelPostedHint') } : {})}
        disabled={reason.trim() === ''}
        confirmLabel={t('inventory.locationMoves.cancel')}
        pending={mutations.cancel.isPending}
        problem={action.problem}
        onConfirm={cancel}
        onClose={() => setCancelling(false)}
      >
        <FormField label={t('inventory.locationMoves.cancelReason')} htmlFor="move-cancel-reason">
          <Textarea
            id="move-cancel-reason"
            rows={2}
            maxLength={300}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
        </FormField>
      </ConfirmDialog>
    </>
  );
}
