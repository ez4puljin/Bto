import { Ban, RotateCcw } from 'lucide-react';
import { Fragment, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useHasPermission } from '@/app/auth-context';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { DialogFormFooter, FormField } from '@/components/form';
import {
  EmptyState,
  ListCard,
  ListTable,
  LoadMore,
  SearchField,
  SkeletonRows,
  TruncateCell,
} from '@/components/list';
import { NativeSelect } from '@/components/native-select';
import { ProblemAlert } from '@/components/problem-alert';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import type { ColumnSpec } from '@/lib/column-layout';
import { formatUbDateTime } from '@/lib/dayjs';
import { formatQty } from '@/lib/money';
import { problemFromError } from '@/lib/problem';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import {
  type DecisionOptions,
  type DecisionResult,
  type NeverRow,
  useDecisionOptions,
  useNeverOrdered,
  useReorderDecisions,
} from './reorder-api';

/** The longest reason (REORDER_REASON_MAX of @tugeel/shared/procurement). */
const REASON_MAX = 300;
const QTY = /^\d{1,11}(\.\d{1,3})?$/;

/** The product a dialog acts on: a snapshot taken when it opened, so the 15 s refresh never moves it. */
export interface DecisionProduct {
  productId: number;
  sku: string;
  name: string;
}

/**
 * «Захиалах» and «Энэ удаа захиалахгүй» (ADR-0258): an open order of the product's main supplier is
 * picked; «Захиалах» writes the quantity (the suggestion in the default purchase unit to start
 * with) through the order grid's save, replacing the line shown; «Энэ удаа захиалахгүй» empties and
 * locks the product's line there with a reason. Both send the line the dialog showed, so a change
 * made meanwhile is shown, not overwritten.
 */
export function OrderDecisionDialog(props: {
  product: DecisionProduct;
  mode: 'order' | 'skip';
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const options = useDecisionOptions(props.product.productId);
  const decisions = useReorderDecisions();
  const action = useAction();
  const [orderId, setOrderId] = useState<number | null>(null);
  const [unitId, setUnitId] = useState<number | null>(null);
  const [qty, setQty] = useState('');
  const [reason, setReason] = useState('');
  const [conflict, setConflict] = useState<string | null>(null);
  const data = options.data;
  const unitLabel = (unit: { name: string; factor: string; isBase?: boolean }): string =>
    unit.isBase === true || unit.factor === '1'
      ? unit.name
      : t('procurement.grid.unitFactor', { unit: unit.name, factor: formatQty(unit.factor) });

  // The form starts from the options once; a later refetch (after a conflict) keeps what was typed.
  useEffect(() => {
    if (!data || orderId !== null) return;
    const first = data.orders.find((order) => order.canEdit) ?? data.orders[0];
    if (first) setOrderId(first.orderId);
    const suggested = data.suggestion.unit;
    setUnitId(suggested?.id ?? data.defaultUnitId);
    setQty(data.suggestion.qty === '0' ? '' : data.suggestion.qty);
  }, [data, orderId]);

  const order = data?.orders.find((row) => row.orderId === orderId);
  const unitName = (id: number) => {
    const unit = data?.units.find((row) => row.id === id);
    return unit ? unitLabel(unit) : '';
  };
  const lineText = (line: { productUnitId: number; qty: string }) =>
    t('inventory.qtyWithUnit', { qty: formatQty(line.qty), unit: unitName(line.productUnitId) });
  const typedQty = qty.replace(/\s/g, '').replace(',', '.');
  const validQty = QTY.test(typedQty) && Number.parseFloat(typedQty) > 0;
  const pending = decisions.order.isPending || decisions.skip.isPending;
  const blocked = !order || !order.canEdit || (props.mode === 'order' && order.skipReason !== null);
  const ready =
    !blocked && (props.mode === 'order' ? validQty && unitId !== null : reason.trim() !== '');

  const handle = async (result: DecisionResult, done: string) => {
    if (result.applied) {
      toast.success(done);
      props.onClose();
      return;
    }
    if (result.conflict) {
      const current = result.conflict;
      setConflict(
        current.qty === null || current.productUnitId === null
          ? t('procurement.reorder.dialog.conflictNone')
          : t('procurement.reorder.dialog.conflict', {
              qty: lineText({ productUnitId: current.productUnitId, qty: current.qty }),
            }),
      );
      await options.refetch();
      return;
    }
    if (result.refused) {
      const why: string = t(`procurement.grid.refusal.${result.refused}`);
      throw new Error(t('procurement.reorder.dialog.refused', { reason: why }));
    }
  };

  const save = () =>
    void action.run(async () => {
      if (!order || !ready) return;
      setConflict(null);
      const previous = {
        previousUnitId: order.line?.productUnitId ?? null,
        previousQty: order.line?.qty ?? null,
      };
      if (props.mode === 'order' && unitId !== null) {
        const result = await decisions.order.mutateAsync({
          productId: props.product.productId,
          orderId: order.orderId,
          productUnitId: unitId,
          qty: typedQty,
          ...previous,
        });
        await handle(
          result,
          t('procurement.reorder.dialog.ordered', { number: order.orderNumber }),
        );
      } else {
        const result = await decisions.skip.mutateAsync({
          productId: props.product.productId,
          orderId: order.orderId,
          reason: reason.trim(),
          ...previous,
        });
        await handle(
          result,
          t('procurement.reorder.dialog.skipped', { number: order.orderNumber }),
        );
      }
    });

  const title = t(
    props.mode === 'order'
      ? 'procurement.reorder.dialog.orderTitle'
      : 'procurement.reorder.dialog.skipTitle',
    { name: props.product.name },
  );

  return (
    <DialogContent size="md" closeLabel={t('common.close')}>
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (!pending) save();
        }}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {props.mode === 'order'
              ? t('procurement.reorder.dialog.orderHint')
              : t('procurement.reorder.dialog.skipHint')}
          </DialogDescription>
        </DialogHeader>
        <ProblemAlert problem={problemFromError(options.error)} onRetry={options.refetch} />
        {data ? orderFields(data) : null}
        {conflict ? (
          <Alert>
            <AlertDescription>{conflict}</AlertDescription>
          </Alert>
        ) : null}
        <ProblemAlert problem={action.problem} />
        <DialogFormFooter
          pending={pending}
          disabled={!ready}
          onCancel={props.onClose}
          submitLabel={
            props.mode === 'order'
              ? t('procurement.reorder.actions.order')
              : t('procurement.reorder.actions.skip')
          }
        />
      </form>
    </DialogContent>
  );

  function orderFields(loaded: DecisionOptions) {
    if (loaded.mainSupplierId === null) {
      return (
        <p className="text-sm text-muted-foreground">
          {t('procurement.reorder.dialog.noSupplier')}
        </p>
      );
    }
    if (loaded.orders.length === 0) {
      return (
        <p className="text-sm text-muted-foreground">
          {t('procurement.reorder.dialog.noOrders', { supplier: loaded.mainSupplierName ?? '' })}
        </p>
      );
    }
    return (
      <>
        <FormField label={t('procurement.reorder.dialog.order')} htmlFor="reorder-order">
          <NativeSelect
            id="reorder-order"
            value={orderId === null ? '' : String(orderId)}
            onChange={(event) => {
              setConflict(null);
              setOrderId(Number.parseInt(event.target.value, 10));
            }}
          >
            {loaded.orders.map((row) => (
              <option key={row.orderId} value={row.orderId}>
                {t('procurement.reorder.dialog.orderOption', {
                  number: row.orderNumber,
                  date: row.orderDate,
                  status: t(`procurement.status.${row.status}`),
                })}
              </option>
            ))}
          </NativeSelect>
        </FormField>
        {order?.line ? (
          <p className="text-sm">
            {t('procurement.reorder.dialog.current', { qty: lineText(order.line) })}
          </p>
        ) : null}
        {order && !order.canEdit ? (
          <p className="text-sm text-destructive">{t('procurement.reorder.dialog.notEditable')}</p>
        ) : null}
        {props.mode === 'order' && order?.skipReason ? (
          <p className="text-sm text-destructive">
            {t('procurement.reorder.dialog.isSkipped', { reason: order.skipReason })}
          </p>
        ) : null}
        {props.mode === 'order' ? (
          <>
            <p className="text-sm text-muted-foreground">
              {loaded.suggestion.unit
                ? t('procurement.reorder.dialog.suggested', {
                    qty: t('inventory.qtyWithUnit', {
                      qty: formatQty(loaded.suggestion.qty),
                      unit: unitLabel(loaded.suggestion.unit),
                    }),
                  })
                : t('procurement.reorder.dialog.nothingSuggested')}
            </p>
            <div className="grid grid-cols-2 gap-3">
              <FormField label={t('procurement.grid.qty')} htmlFor="reorder-qty">
                <Input
                  id="reorder-qty"
                  inputMode="decimal"
                  autoComplete="off"
                  className="text-right font-mono"
                  aria-invalid={qty !== '' && !validQty ? true : undefined}
                  value={qty}
                  onChange={(event) => setQty(event.target.value)}
                  onFocus={(event) => event.currentTarget.select()}
                />
              </FormField>
              <FormField label={t('procurement.grid.unit')} htmlFor="reorder-unit">
                <NativeSelect
                  id="reorder-unit"
                  value={unitId === null ? '' : String(unitId)}
                  onChange={(event) => setUnitId(Number.parseInt(event.target.value, 10))}
                >
                  {loaded.units.map((unit) => (
                    <option key={unit.id} value={unit.id}>
                      {unitLabel(unit)}
                    </option>
                  ))}
                </NativeSelect>
              </FormField>
            </div>
          </>
        ) : (
          <FormField label={t('procurement.reorder.dialog.reason')} htmlFor="reorder-reason">
            <Textarea
              id="reorder-reason"
              maxLength={REASON_MAX}
              rows={3}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
            />
          </FormField>
        )}
      </>
    );
  }
}

/** «Огт захиалахгүй» (ADR-0258): with a reason, the product leaves the window for good. */
export function NeverOrderDialog(props: { product: DecisionProduct; onClose: () => void }) {
  const { t } = useTranslation();
  const decisions = useReorderDecisions();
  const action = useAction();
  const [reason, setReason] = useState('');
  const save = () =>
    void action.run(async () => {
      if (reason.trim() === '') return;
      await decisions.never.mutateAsync({
        productId: props.product.productId,
        reason: reason.trim(),
      });
      toast.success(t('procurement.reorder.dialog.neverSaved', { name: props.product.name }));
      props.onClose();
    });
  return (
    <DialogContent size="md" closeLabel={t('common.close')}>
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (!decisions.never.isPending) save();
        }}
      >
        <DialogHeader>
          <DialogTitle>
            {t('procurement.reorder.dialog.neverTitle', { name: props.product.name })}
          </DialogTitle>
          <DialogDescription>{t('procurement.reorder.dialog.neverHint')}</DialogDescription>
        </DialogHeader>
        <FormField label={t('procurement.reorder.dialog.reason')} htmlFor="reorder-never-reason">
          <Textarea
            id="reorder-never-reason"
            maxLength={REASON_MAX}
            rows={3}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
        </FormField>
        <ProblemAlert problem={action.problem} />
        <DialogFormFooter
          pending={decisions.never.isPending}
          disabled={reason.trim() === ''}
          onCancel={props.onClose}
          submitLabel={t('procurement.reorder.actions.never')}
        />
      </form>
    </DialogContent>
  );
}

const NEVER_COLUMNS: readonly ColumnSpec[] = [
  { key: 'product', kind: 'text', weight: 3, min: 12 },
  { key: 'reason', kind: 'text', weight: 2, min: 10 },
  { key: 'by', kind: 'text', weight: 1, min: 8, drop: 1 },
  { key: 'onHand', kind: 'qty', width: 6.5 },
  { key: 'reserved', kind: 'qty', width: 6.5, drop: 2 },
  { key: 'available', kind: 'qty', width: 6.5 },
  { key: 'actions', kind: 'text', weight: 1, min: 17 },
];

/**
 * «Огт захиалахгүй бараа» (ADR-0258): the products the buyer never orders again, with the reason,
 * who and when, and every location's stock under the row. «Сэргээх» puts a product back in the
 * window; «Идэвхгүй болгох» (the catalog's right) is open only with nothing on hand anywhere.
 */
export function NeverOrderedList() {
  const { t } = useTranslation();
  const [search, setSearch] = useState('');
  const list = useNeverOrdered(search.trim());
  const decisions = useReorderDecisions();
  const action = useAction();
  const mayEdit = useHasPermission('procurement.orders.edit');
  const mayDeactivate = useHasPermission('catalog.products.manage');
  const [deactivating, setDeactivating] = useState<NeverRow | null>(null);
  const rows = list.data?.pages.flatMap((page) => page.data) ?? [];
  const qty = (value: string, unit: string) =>
    t('inventory.qtyWithUnit', { qty: formatQty(value), unit });

  const restore = (row: NeverRow) =>
    void action.run(async () => {
      await decisions.restore.mutateAsync(row.productId);
      toast.success(t('procurement.reorder.never.restored', { name: row.name }));
    });
  const deactivate = (row: NeverRow) =>
    void action.run(async () => {
      await decisions.deactivate.mutateAsync(row.productId);
      toast.success(t('procurement.reorder.never.deactivated', { name: row.name }));
      setDeactivating(null);
    });

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <SearchField
          aria-label={t('procurement.reorder.search')}
          placeholder={t('procurement.reorder.searchPlaceholder')}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
      </div>
      <ProblemAlert problem={problemFromError(list.error)} onRetry={list.refetch} />
      <ProblemAlert problem={deactivating ? null : action.problem} />
      <ListCard scroll>
        <ListTable columns={NEVER_COLUMNS} aria-label={t('procurement.reorder.tabs.never')}>
          <TableHeader>
            <TableRow>
              <TableHead>{t('procurement.reorder.columns.product')}</TableHead>
              <TableHead>{t('procurement.reorder.never.reason')}</TableHead>
              <TableHead>{t('procurement.reorder.never.by')}</TableHead>
              <TableHead className="text-right">
                {t('procurement.reorder.columns.onHand')}
              </TableHead>
              <TableHead className="text-right">
                {t('procurement.reorder.columns.reserved')}
              </TableHead>
              <TableHead className="text-right">
                {t('procurement.reorder.columns.available')}
              </TableHead>
              <TableHead>
                <span className="sr-only">{t('common.actions')}</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {list.isPending ? <SkeletonRows columns={NEVER_COLUMNS.length} /> : null}
            {rows.map((row) => (
              <Fragment key={row.productId}>
                <TableRow>
                  <TruncateCell text={`${row.sku} ${row.name}`}>
                    <span className="flex items-center gap-1.5">
                      <Link
                        to={`/inventory/stock/${row.productId}`}
                        className="min-w-0 truncate text-link underline-offset-4 hover:underline"
                      >
                        <span className="font-mono text-muted-foreground">{row.sku}</span>{' '}
                        {row.name}
                      </Link>
                      {row.status === 'INACTIVE' ? (
                        <Badge variant="secondary">{t('procurement.reorder.never.inactive')}</Badge>
                      ) : null}
                    </span>
                  </TruncateCell>
                  <TruncateCell text={row.reason} />
                  <TruncateCell
                    text={t('procurement.reorder.never.byLine', {
                      name: row.createdByName ?? t('common.none'),
                      at: formatUbDateTime(Date.parse(row.createdAt)),
                    })}
                  />
                  <TableCell className="text-right font-mono font-medium">
                    {qty(row.onHand, row.baseUnitName)}
                  </TableCell>
                  <TableCell className="text-right font-mono">
                    {qty(row.reserved, row.baseUnitName)}
                  </TableCell>
                  <TableCell className="text-right font-mono">
                    {qty(row.available, row.baseUnitName)}
                  </TableCell>
                  <TableCell className="py-1">
                    <span className="flex justify-end gap-1">
                      {mayEdit ? (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={decisions.restore.isPending}
                          onClick={() => restore(row)}
                        >
                          <RotateCcw />
                          {t('procurement.reorder.actions.restore')}
                        </Button>
                      ) : null}
                      {mayEdit && mayDeactivate && row.status === 'ACTIVE' ? (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={!row.canDeactivate}
                          title={
                            row.canDeactivate
                              ? undefined
                              : t('procurement.reorder.never.hasStockHint')
                          }
                          onClick={() => {
                            action.clear();
                            setDeactivating(row);
                          }}
                        >
                          <Ban />
                          {t('procurement.reorder.actions.deactivate')}
                        </Button>
                      ) : null}
                    </span>
                  </TableCell>
                </TableRow>
                {row.locations.map((line) => (
                  <TableRow key={`${row.productId}:${line.warehouseId}`} className="bg-fill/40">
                    <TruncateCell
                      className="pl-6 text-muted-foreground"
                      text={line.warehouseName}
                    />
                    <TableCell />
                    <TableCell />
                    <TableCell className="text-right font-mono">
                      {qty(line.onHand, row.baseUnitName)}
                    </TableCell>
                    <TableCell className="text-right font-mono">
                      {qty(line.reserved, row.baseUnitName)}
                    </TableCell>
                    <TableCell className="text-right font-mono">
                      {qty(line.available, row.baseUnitName)}
                    </TableCell>
                    <TableCell />
                  </TableRow>
                ))}
              </Fragment>
            ))}
          </TableBody>
        </ListTable>
        {!list.isPending && !list.error && rows.length === 0 ? (
          <EmptyState icon={Ban} title={t('procurement.reorder.never.empty')} />
        ) : null}
        <LoadMore query={list} />
      </ListCard>
      <ConfirmDialog
        open={deactivating !== null}
        title={t('procurement.reorder.never.deactivateTitle', { name: deactivating?.name ?? '' })}
        description={t('procurement.reorder.never.deactivateHint')}
        confirmLabel={t('procurement.reorder.actions.deactivate')}
        pending={decisions.deactivate.isPending}
        problem={action.problem}
        onConfirm={() => {
          if (deactivating) deactivate(deactivating);
        }}
        onClose={() => setDeactivating(null)}
      />
    </div>
  );
}

/**
 * The order grid's mark of «Энэ удаа захиалахгүй» (ADR-0258): «Захиалахгүй: <шалтгаан>» beside the
 * product, whose cell is locked, and «Буцаах» for whoever may type the supplier's quantities.
 */
export function GridSkipMark(props: {
  orderId: number;
  productId: number;
  reason: string;
  canUndo: boolean;
}) {
  const { t } = useTranslation();
  const decisions = useReorderDecisions();
  const action = useAction();
  const undo = () =>
    void action
      .run(async () => {
        await decisions.unskip.mutateAsync({ productId: props.productId, orderId: props.orderId });
        toast.success(t('procurement.grid.skipUndone'));
      })
      .then((done) => {
        if (!done) toast.warning(t('procurement.grid.skipUndoFailed'));
      });
  return (
    <span className="inline-flex min-w-0 items-center gap-1">
      <Badge variant="warning" className="min-w-0 truncate" title={props.reason}>
        {t('procurement.grid.skipped', { reason: props.reason })}
      </Badge>
      {props.canUndo ? (
        <Button
          type="button"
          variant="ghost"
          size="xs"
          disabled={decisions.unskip.isPending}
          onClick={undo}
        >
          {t('procurement.reorder.actions.restoreCell')}
        </Button>
      ) : null}
    </span>
  );
}
