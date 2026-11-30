import { Decimal } from '@tugeel/shared/money';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { DialogFormFooter, FormField } from '@/components/form';
import { NativeSelect } from '@/components/native-select';
import { ProblemAlert } from '@/components/problem-alert';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import {
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { formatCount, formatQty, formatTugrik } from '@/lib/money';
import { problemFromError } from '@/lib/problem';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import {
  type BulkItem,
  type BulkPreview,
  type BulkResult,
  useBulkAdd,
  useBulkPreview,
} from './reorder-api';

const QTY = /^\d{1,11}(\.\d{1,3})?$/;
const cleanQty = (value: string) => value.replace(/\s/g, '').replace(',', '.');
const validQty = (value: string) => QTY.test(value) && Number.parseFloat(value) > 0;

/**
 * «Саналыг захиалгад нэмэх» (ADR-0260): every suggestion of the supplier the window is filtered to,
 * into one open order at once. The products out or running low with a suggestion — not
 * never-ordered, not «Энэ удаа захиалахгүй» in that order — each with a tick and its quantity in
 * the purchase unit; a product already in the order shows its quantity there and is left as it is
 * unless «Одоогийн тоог солих» is ticked. «Нэмэх» sends them in one request through the order
 * grid's own save and shows what was added, left and refused.
 */
export function BulkAddDialog(props: { supplierId: number; onClose: () => void }) {
  const { t } = useTranslation();
  const [orderId, setOrderId] = useState<number | undefined>();
  const preview = useBulkPreview(props.supplierId, orderId);
  const add = useBulkAdd();
  const action = useAction();
  const data = preview.data;
  const [picked, setPicked] = useState<ReadonlySet<number>>(new Set());
  const [qty, setQty] = useState<ReadonlyMap<number, string>>(new Map());
  const [replace, setReplace] = useState(false);
  const [result, setResult] = useState<{ value: BulkResult; names: Map<number, BulkItem> } | null>(
    null,
  );
  // Each order read starts from its own suggestions, every product ticked that may be written.
  const loadedFor = data ? `${data.orderId ?? ''}` : null;
  const [startedFor, setStartedFor] = useState<string | null>(null);
  useEffect(() => {
    if (!data || loadedFor === startedFor) return;
    setStartedFor(loadedFor);
    setPicked(new Set(data.items.filter((item) => !item.blocked).map((item) => item.productId)));
    setQty(new Map(data.items.map((item) => [item.productId, item.suggestion.qty])));
  }, [data, loadedFor, startedFor]);

  const order = data?.orders.find((row) => row.orderId === data.orderId);
  const items = data?.items ?? [];
  const writable = items.filter((item) => item.blocked === null);
  const chosen = writable.filter((item) => picked.has(item.productId));
  const typed = (item: BulkItem) => cleanQty(qty.get(item.productId) ?? '');
  const ready =
    order !== undefined &&
    order.canEdit &&
    chosen.length > 0 &&
    chosen.every((item) => validQty(typed(item)));

  const unitOf = (item: BulkItem) => item.suggestion.unit?.name ?? '';
  const qtyText = (value: string, unit: string) =>
    t('inventory.qtyWithUnit', { qty: formatQty(value), unit });

  const save = () =>
    void action.run(async () => {
      if (!ready || data?.orderId == null || !order) return;
      const lines = chosen.flatMap((item) =>
        item.suggestion.unit
          ? [
              {
                productId: item.productId,
                productUnitId: item.suggestion.unit.id,
                qty: typed(item),
                previousUnitId: item.line?.productUnitId ?? null,
                previousQty: item.line?.qty ?? null,
              },
            ]
          : [],
      );
      const value = await add.mutateAsync({
        supplierId: props.supplierId,
        orderId: data.orderId,
        replace,
        lines,
      });
      setResult({ value, names: new Map(items.map((item) => [item.productId, item])) });
      const count = value.added.length + value.replaced.length;
      if (count > 0) {
        toast.success(t('procurement.reorder.bulk.done', { number: order.orderNumber, count }));
      }
      // The order's lines changed: read the products again, keeping the order.
      setStartedFor(null);
      await preview.refetch();
    });

  return (
    <DialogContent size="xl" closeLabel={t('common.close')}>
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (!add.isPending) save();
        }}
      >
        <DialogHeader>
          <DialogTitle>
            {t('procurement.reorder.bulk.title', { supplier: data?.supplierName ?? '' })}
          </DialogTitle>
          <DialogDescription>{t('procurement.reorder.bulk.hint')}</DialogDescription>
        </DialogHeader>
        <ProblemAlert problem={problemFromError(preview.error)} onRetry={preview.refetch} />
        {data ? body(data) : null}
        {data?.money ? (
          <MoneyLines
            money={data.money}
            lines={chosen.map((item) => ({ qty: typed(item), unitPrice: item.unitPrice }))}
          />
        ) : null}
        {result ? <ResultLines result={result.value} names={result.names} /> : null}
        <ProblemAlert problem={action.problem} />
        <DialogFormFooter
          pending={add.isPending}
          disabled={!ready}
          onCancel={props.onClose}
          submitLabel={t('procurement.reorder.bulk.submit', { count: chosen.length })}
        />
      </form>
    </DialogContent>
  );

  function body(loaded: BulkPreview) {
    if (loaded.orders.length === 0) {
      return (
        <p className="text-sm text-muted-foreground">
          {t('procurement.reorder.bulk.noOrders', { supplier: loaded.supplierName })}
        </p>
      );
    }
    const allPicked = writable.length > 0 && chosen.length === writable.length;
    return (
      <>
        <FormField label={t('procurement.reorder.bulk.order')} htmlFor="bulk-order">
          <NativeSelect
            id="bulk-order"
            value={loaded.orderId === null ? '' : String(loaded.orderId)}
            onChange={(event) => {
              setResult(null);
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
        {order && !order.canEdit ? (
          <p className="text-sm text-destructive">{t('procurement.reorder.dialog.notEditable')}</p>
        ) : null}
        <div className="flex items-start gap-2">
          <Checkbox
            id="bulk-replace"
            checked={replace}
            onCheckedChange={(on) => setReplace(on === true)}
          />
          <div className="grid gap-0.5">
            <Label htmlFor="bulk-replace">{t('procurement.reorder.bulk.replace')}</Label>
            <p className="text-[0.75rem] text-muted-foreground">
              {t('procurement.reorder.bulk.replaceHint')}
            </p>
          </div>
        </div>
        {items.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('procurement.reorder.bulk.empty')}</p>
        ) : (
          <div className="max-h-[min(24rem,50vh)] overflow-auto rounded-md border">
            <table className="w-full text-[0.8125rem]">
              <thead className="sticky top-0 bg-card text-left text-muted-foreground">
                <tr>
                  <th className="w-10 px-2 py-1.5">
                    <Checkbox
                      aria-label={t('procurement.reorder.bulk.selectAll')}
                      checked={allPicked}
                      disabled={writable.length === 0}
                      onCheckedChange={(on) =>
                        setPicked(
                          on === true ? new Set(writable.map((item) => item.productId)) : new Set(),
                        )
                      }
                    />
                  </th>
                  <th className="px-2 py-1.5 font-normal">
                    {t('procurement.reorder.bulk.columns.product')}
                  </th>
                  <th className="px-2 py-1.5 font-normal">
                    {t('procurement.reorder.bulk.columns.status')}
                  </th>
                  <th className="px-2 py-1.5 text-right font-normal">
                    {t('procurement.reorder.bulk.columns.current')}
                  </th>
                  <th className="px-2 py-1.5 text-right font-normal">
                    {t('procurement.reorder.bulk.columns.qty')}
                  </th>
                </tr>
              </thead>
              <tbody>
                {items.map((item) => {
                  const on = picked.has(item.productId);
                  const value = qty.get(item.productId) ?? '';
                  const bad = on && !validQty(cleanQty(value));
                  return (
                    <tr key={item.productId} className="border-t">
                      <td className="px-2 py-1">
                        <Checkbox
                          aria-label={t('procurement.reorder.bulk.select', { name: item.name })}
                          checked={on}
                          disabled={item.blocked !== null}
                          onCheckedChange={(next) =>
                            setPicked((previous) => {
                              const copy = new Set(previous);
                              if (next === true) copy.add(item.productId);
                              else copy.delete(item.productId);
                              return copy;
                            })
                          }
                        />
                      </td>
                      <td className="px-2 py-1">
                        <span className="font-mono text-muted-foreground">{item.sku}</span>{' '}
                        {item.name}
                        {item.blocked ? (
                          <span className="block text-[0.75rem] text-destructive">
                            {t(`procurement.reorder.bulk.blocked.${item.blocked}`)}
                          </span>
                        ) : null}
                      </td>
                      <td className="px-2 py-1">
                        <Badge variant={item.status === 'OUT' ? 'destructive' : 'warning'}>
                          {t(`procurement.reorder.statuses.${item.status}`)}
                        </Badge>
                      </td>
                      <td className="px-2 py-1 text-right font-mono">
                        {item.line ? qtyText(item.line.qty, item.line.unitName) : t('common.none')}
                        {item.line && !replace && on ? (
                          <span className="block font-sans text-[0.75rem] text-muted-foreground">
                            {t('procurement.reorder.bulk.keeps')}
                          </span>
                        ) : null}
                      </td>
                      <td className="px-2 py-1">
                        <span className="flex items-center justify-end gap-1.5">
                          <Input
                            inputMode="decimal"
                            autoComplete="off"
                            aria-label={t('procurement.reorder.bulk.qtyOf', { name: item.name })}
                            aria-invalid={bad ? true : undefined}
                            className="h-8 w-20 text-right font-mono"
                            disabled={item.blocked !== null}
                            value={value}
                            onChange={(event) =>
                              setQty((previous) =>
                                new Map(previous).set(item.productId, event.target.value),
                              )
                            }
                            onFocus={(event) => event.currentTarget.select()}
                          />
                          <span className="min-w-12 text-muted-foreground">{unitOf(item)}</span>
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </>
    );
  }
}

/**
 * The money beside the chosen lines (ADR-0266), for price readers: their value at the last
 * purchase prices, against the supplier's smallest order and what is left of this month's plan.
 */
function MoneyLines(props: {
  money: NonNullable<BulkPreview['money']>;
  lines: { qty: string; unitPrice: string | null }[];
}) {
  const { t } = useTranslation();
  const { money, lines } = props;
  let value = new Decimal(0);
  let unpriced = 0;
  for (const line of lines) {
    if (line.unitPrice === null || !validQty(line.qty)) {
      unpriced += line.unitPrice === null ? 1 : 0;
      continue;
    }
    value = value.plus(new Decimal(line.qty).times(line.unitPrice));
  }
  const amount = value.toFixed(2);
  const min = money.minOrder === null ? null : new Decimal(money.minOrder);
  const left = money.planLeft === null ? null : new Decimal(money.planLeft).minus(value);
  return (
    <div className="space-y-0.5 rounded-md border bg-fill/40 px-3 py-2 text-[0.8125rem]">
      <p>
        {t('procurement.reorder.bulk.money.value', { amount: formatTugrik(amount) })}
        {unpriced > 0
          ? ` · ${t('procurement.reorder.bulk.money.unpriced', { count: formatCount(unpriced) })}`
          : null}
      </p>
      {min !== null ? (
        value.lt(min) ? (
          <p className="text-warning">
            {t('procurement.reorder.bulk.money.belowMin', {
              min: formatTugrik(min.toFixed(2)),
              short: formatTugrik(min.minus(value).toFixed(2)),
            })}
          </p>
        ) : (
          <p className="text-muted-foreground">
            {t('procurement.reorder.bulk.money.minReached', { min: formatTugrik(min.toFixed(2)) })}
          </p>
        )
      ) : null}
      {left === null ? (
        <p className="text-muted-foreground">{t('procurement.reorder.noPlan')}</p>
      ) : left.lt(0) ? (
        <p className="text-destructive">
          {t('procurement.reorder.bulk.money.overPlan', {
            over: formatTugrik(left.negated().toFixed(2)),
          })}
        </p>
      ) : (
        <p className="text-muted-foreground">
          {t('procurement.reorder.bulk.money.planLeft', { left: formatTugrik(left.toFixed(2)) })}
        </p>
      )}
    </div>
  );
}

/** What «Нэмэх» did: added, replaced, left (with why) and refused (with why). */
function ResultLines(props: { result: BulkResult; names: Map<number, BulkItem> }) {
  const { t } = useTranslation();
  const { result, names } = props;
  const nameOf = (productId: number) => {
    const item = names.get(productId);
    return item ? `${item.sku} ${item.name}` : String(productId);
  };
  return (
    <div className="rounded-md border bg-fill/40 p-3 text-[0.8125rem]" aria-live="polite">
      <p className="font-medium">{t('procurement.reorder.bulk.resultTitle')}</p>
      <p>
        {[
          t('procurement.reorder.bulk.added', { count: formatCount(result.added.length) }),
          t('procurement.reorder.bulk.replaced', { count: formatCount(result.replaced.length) }),
          t('procurement.reorder.bulk.skipped', { count: formatCount(result.skipped.length) }),
          t('procurement.reorder.bulk.refused', { count: formatCount(result.refused.length) }),
        ].join(' · ')}
      </p>
      {result.skipped.length + result.refused.length > 0 ? (
        <ul className="mt-1 list-disc space-y-0.5 pl-5">
          {result.skipped.map((row) => (
            <li key={`s${row.productId}`}>
              {t('procurement.reorder.bulk.reasonLine', {
                name: nameOf(row.productId),
                reason: t(`procurement.reorder.bulk.skipReasons.${row.reason}`),
              })}
            </li>
          ))}
          {result.refused.map((row) => {
            const item = names.get(row.productId);
            const current = row.current;
            const reason =
              row.reason !== 'CHANGED'
                ? t(`procurement.reorder.bulk.refuseReasons.${row.reason}`)
                : current?.qty == null
                  ? t('procurement.reorder.bulk.refuseReasons.CHANGED_NONE')
                  : t('procurement.reorder.bulk.refuseReasons.CHANGED', {
                      qty: t('inventory.qtyWithUnit', {
                        qty: formatQty(current.qty),
                        unit:
                          item?.suggestion.unit?.id === current.productUnitId
                            ? item.suggestion.unit.name
                            : item?.line?.productUnitId === current.productUnitId
                              ? item.line.unitName
                              : '',
                      }),
                    });
            return (
              <li key={`r${row.productId}`} className="text-destructive">
                {t('procurement.reorder.bulk.reasonLine', { name: nameOf(row.productId), reason })}
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}
