import { Decimal } from '@tugeel/shared/money';
import { businessDate } from '@tugeel/shared/time';
import { CalendarClock, PackageCheck } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useHasPermission } from '@/app/auth-context';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { DateInput } from '@/components/date-input';
import { FormField } from '@/components/form';
import { ListTable } from '@/components/list';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import type { ColumnSpec } from '@/lib/column-layout';
import { formatQty } from '@/lib/money';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import { cn } from '@/lib/utils';
import { randomUuid } from '@/lib/uuid';
import { type ReceiptDetail, type ReceiptLine, useInventoryMutations } from './api';
import { isQty, parseCount, useWarehouseOptions } from './helpers';
import { expectedDayOf } from './receipt-date';
import { WarehouseSelect } from './shared';
import { useWritableWarehouses } from './writable-warehouses';

const PLACES = ['WHOLESALE', 'STORE'] as const;

/** «Өнөөдөр ирнэ», «2 хоног хэтэрсэн» or the day still ahead. */
export function ExpectedDay({ date }: { date: string }) {
  const { t } = useTranslation();
  const today = businessDate();
  if (date === today)
    return <Badge variant="warning">{t('inventory.receipt.arrival.today')}</Badge>;
  if (date > today) {
    return <Badge variant="secondary">{t('inventory.receipt.arrival.on', { date })}</Badge>;
  }
  const count = Math.round((Date.parse(today) - Date.parse(date)) / 86_400_000);
  return (
    <Badge variant="destructive">{t('inventory.receipt.arrival.late', { date, count })}</Badge>
  );
}

/** What was typed on a line; a line not touched is ticked, whole, for its own warehouse. */
interface Typed {
  left?: boolean;
  qty?: string;
  warehouseId?: number;
}

/**
 * Goods of a posted receipt that are not here yet (ADR-0421, owner 2026-12-28): the keeper ticks
 * what came, with the part that did when not all of it, and where it goes, and confirms it onto the
 * stock; or awaits the ticked goods on another day. Every line starts ticked: the usual truck
 * brings everything.
 */
export function AwaitedLines({
  receiptId,
  lines,
}: {
  receiptId: number;
  lines: readonly ReceiptLine[];
}) {
  const { t } = useTranslation();
  const canManage = useHasPermission('inventory.receipts.manage');
  const { arriveReceipt, postponeReceipt } = useInventoryMutations();
  const action = useAction();
  const places = useWarehouseOptions(PLACES).options;
  const writable = useWritableWarehouses();
  const [typed, setTyped] = useState<ReadonlyMap<number, Typed>>(new Map());
  const [asking, setAsking] = useState<'arrive' | 'postpone' | null>(null);
  const [key, setKey] = useState(randomUuid);
  const [day, setDay] = useState('');
  const [reason, setReason] = useState('');

  const today = businessDate();
  const mayWrite = (warehouseId: number) => writable === null || writable.has(warehouseId);
  const change = (id: number, patch: Typed) =>
    setTyped((current) => new Map(current).set(id, { ...current.get(id), ...patch }));
  const rows = lines.map((line) => {
    const own = typed.get(line.id) ?? {};
    const text = own.qty ?? new Decimal(line.enteredQty).toFixed();
    const count = parseCount(text);
    const qty =
      count !== null && isQty(count) && new Decimal(count).lte(line.enteredQty) ? count : null;
    return {
      line,
      ticked: canManage && !own.left,
      text,
      qty,
      warehouseId: own.warehouseId ?? line.warehouseId,
    };
  });
  const chosen = rows.filter((row) => row.ticked);
  const partial = chosen.filter(
    (row) => row.qty !== null && !new Decimal(row.qty).eq(row.line.enteredQty),
  );
  const badQty = chosen.some((row) => row.qty === null);
  const foreign = chosen.filter((row) => !mayWrite(row.warehouseId));
  // Different days of one receipt: a line put off before. One day stands in the card's head.
  const severalDays = new Set(lines.map((line) => line.expectedOn)).size > 1;
  const dayMissing = (asking === 'postpone' || partial.length > 0) && (day === '' || day < today);

  const ask = (what: 'arrive' | 'postpone') => {
    action.clear();
    setKey(randomUuid());
    setDay('');
    setReason('');
    setAsking(what);
  };
  const arrive = () =>
    void action.run(async () => {
      await arriveReceipt.mutateAsync({
        id: receiptId,
        key,
        body: {
          lines: chosen.map((row) => ({
            lineId: row.line.id,
            ...(partial.includes(row) && row.qty !== null ? { enteredQty: row.qty } : {}),
            ...(row.warehouseId === row.line.warehouseId ? {} : { warehouseId: row.warehouseId }),
          })),
          ...(partial.length > 0 ? { restExpectedOn: day } : {}),
        },
      });
      setAsking(null);
      setTyped(new Map());
      toast.success(t('inventory.receipt.arrival.arrived', { count: chosen.length }));
    });
  const postpone = () =>
    void action.run(async () => {
      await postponeReceipt.mutateAsync({
        id: receiptId,
        key,
        body: {
          lineIds: chosen.map((row) => row.line.id),
          expectedOn: day,
          ...(reason.trim() ? { reason: reason.trim() } : {}),
        },
      });
      setAsking(null);
      setTyped(new Map());
      toast.success(t('inventory.receipt.arrival.postponed', { count: chosen.length, date: day }));
    });

  const columns: ColumnSpec[] = [
    ...(canManage ? [{ key: 'check', kind: 'check' } as const] : []),
    { key: 'product', kind: 'text', weight: 3, min: 11 },
    ...(severalDays ? [{ key: 'day', kind: 'status', width: 9 } as const] : []),
    { key: 'awaited', kind: 'qty', width: 7 },
    ...(canManage ? [{ key: 'qty', kind: 'qty', width: 7 } as const] : []),
    canManage
      ? { key: 'warehouse', kind: 'status', width: 11 }
      : { key: 'warehouse', kind: 'text', weight: 1, min: 8 },
  ];
  const dayField = (label: string) => (
    <FormField label={label} htmlFor={`arrival-day-${receiptId}`}>
      <DateInput
        id={`arrival-day-${receiptId}`}
        value={day}
        min={today}
        required
        onChange={setDay}
        aria-invalid={day !== '' && day < today}
      />
    </FormField>
  );

  return (
    <div className="flex flex-col gap-3">
      <ListTable columns={columns}>
        <TableHeader>
          <TableRow>
            {canManage ? (
              <TableHead>
                <Checkbox
                  aria-label={t('inventory.receipt.arrival.selectAll')}
                  checked={
                    chosen.length === rows.length
                      ? true
                      : chosen.length > 0
                        ? 'indeterminate'
                        : false
                  }
                  onCheckedChange={(checked) =>
                    rows.forEach((row) => change(row.line.id, { left: checked !== true }))
                  }
                />
              </TableHead>
            ) : null}
            <TableHead>{t('inventory.product')}</TableHead>
            {severalDays ? (
              <TableHead>{t('inventory.receipt.arrival.expectedOn')}</TableHead>
            ) : null}
            <TableHead className="text-right">{t('inventory.receipt.arrival.awaited')}</TableHead>
            {canManage ? (
              <TableHead className="text-right">{t('inventory.receipt.arrival.came')}</TableHead>
            ) : null}
            <TableHead>{t('inventory.receipt.arrival.place')}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => {
            const { line } = row;
            const product = t('inventory.productUnit', {
              product: line.productName,
              unit: line.unitName,
            });
            return (
              <TableRow key={line.id} className={cn(canManage && !row.ticked && 'opacity-60')}>
                {canManage ? (
                  <TableCell className="p-0 first:pl-0">
                    <label className="flex cursor-pointer items-center py-2.5 pr-3 pl-4">
                      <Checkbox
                        aria-label={t('inventory.receipt.arrival.selectLine', { product })}
                        checked={row.ticked}
                        onCheckedChange={(checked) => change(line.id, { left: checked !== true })}
                      />
                    </label>
                  </TableCell>
                ) : null}
                <TableCell className="whitespace-normal">
                  <Link
                    to={`/catalog/products/${line.productId}`}
                    className="font-medium underline-offset-4 hover:text-primary hover:underline"
                  >
                    {line.productName}
                  </Link>{' '}
                  <span className="font-mono text-[0.8125rem] text-muted-foreground">
                    {line.productSku}
                  </span>
                  {line.freeGoods ? (
                    <Badge variant="success" className="ml-2">
                      {t('inventory.receipt.panel.free')}
                    </Badge>
                  ) : null}
                </TableCell>
                {severalDays ? (
                  <TableCell>
                    {line.expectedOn ? <ExpectedDay date={line.expectedOn} /> : null}
                  </TableCell>
                ) : null}
                <TableCell className="text-right font-mono">
                  {t('inventory.qtyWithUnit', {
                    qty: formatQty(line.enteredQty),
                    unit: line.unitName,
                  })}
                </TableCell>
                {canManage ? (
                  <TableCell className="text-right">
                    <Input
                      aria-label={t('inventory.receipt.arrival.cameOf', { product })}
                      inputMode="decimal"
                      autoComplete="off"
                      className="ml-auto w-22 text-right font-mono"
                      disabled={!row.ticked}
                      aria-invalid={(row.ticked && row.qty === null) || undefined}
                      value={row.text}
                      onChange={(event) => change(line.id, { qty: event.target.value })}
                    />
                  </TableCell>
                ) : null}
                <TableCell>
                  {canManage ? (
                    <WarehouseSelect
                      label={t('inventory.receipt.arrival.placeOf', { product })}
                      className="w-full"
                      options={places.filter(
                        (place) => mayWrite(place.id) || place.id === line.warehouseId,
                      )}
                      value={row.warehouseId}
                      emptyLabel={line.warehouseName}
                      onChange={(warehouseId) =>
                        change(line.id, { warehouseId: warehouseId ?? line.warehouseId })
                      }
                    />
                  ) : (
                    line.warehouseName
                  )}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </ListTable>
      {canManage ? (
        <>
          {badQty ? (
            <p role="alert" className="text-[0.8125rem] text-destructive">
              {t('inventory.receipt.arrival.badQty')}
            </p>
          ) : null}
          {foreign.length > 0 ? (
            <p className="text-[0.8125rem] text-warning">
              {t('inventory.receipt.arrival.foreign', {
                warehouses: [...new Set(foreign.map((row) => row.line.warehouseName))].join(', '),
              })}
            </p>
          ) : null}
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              variant="outline"
              disabled={chosen.length === 0}
              onClick={() => ask('postpone')}
            >
              <CalendarClock />
              {t('inventory.receipt.arrival.postpone')}
            </Button>
            <Button
              disabled={chosen.length === 0 || badQty || foreign.length > 0}
              onClick={() => ask('arrive')}
            >
              <PackageCheck />
              {t('inventory.receipt.arrival.confirm', { count: chosen.length })}
            </Button>
          </div>
        </>
      ) : null}
      <ConfirmDialog
        open={asking === 'arrive'}
        variant="default"
        title={t('inventory.receipt.arrival.confirmTitle')}
        description={t('inventory.receipt.arrival.confirmDescription', { count: chosen.length })}
        confirmLabel={t('inventory.receipt.arrival.confirmAction')}
        {...(partial.length > 0 ? { initialFocus: 'first' as const } : {})}
        pending={arriveReceipt.isPending}
        disabled={dayMissing}
        problem={action.problem}
        onConfirm={arrive}
        onClose={() => setAsking(null)}
      >
        {partial.length > 0 ? (
          <div className="flex flex-col gap-3">
            <div className="rounded-lg bg-warning-soft px-3 py-2 text-sm">
              <p className="font-medium">{t('inventory.receipt.arrival.partTitle')}</p>
              <ul className="mt-1 max-h-40 overflow-y-auto">
                {partial.map(({ line, qty }) => (
                  <li key={line.id}>
                    {t('inventory.receipt.arrival.partLine', {
                      product: line.productName,
                      rest: formatQty(new Decimal(line.enteredQty).minus(qty ?? 0).toFixed()),
                      unit: line.unitName,
                    })}
                  </li>
                ))}
              </ul>
            </div>
            {dayField(t('inventory.receipt.arrival.restOn'))}
          </div>
        ) : null}
      </ConfirmDialog>
      <ConfirmDialog
        open={asking === 'postpone'}
        variant="default"
        initialFocus="first"
        title={t('inventory.receipt.arrival.postponeTitle')}
        description={t('inventory.receipt.arrival.postponeDescription', { count: chosen.length })}
        confirmLabel={t('inventory.receipt.arrival.postpone')}
        pending={postponeReceipt.isPending}
        disabled={dayMissing}
        problem={action.problem}
        onConfirm={postpone}
        onClose={() => setAsking(null)}
      >
        <div className="flex flex-col gap-3">
          {dayField(t('inventory.receipt.arrival.newDay'))}
          <FormField
            label={t('inventory.receipt.arrival.reason')}
            htmlFor={`arrival-reason-${receiptId}`}
          >
            <Input
              id={`arrival-reason-${receiptId}`}
              maxLength={500}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
            />
          </FormField>
        </div>
      </ConfirmDialog>
    </div>
  );
}

/** «Ирэх бараа» on a posted receipt: nothing once every line is here. */
export function AwaitedCard({ detail }: { detail: ReceiptDetail }) {
  const { t } = useTranslation();
  const lines = detail.lines.filter((line) => line.awaited);
  const day = expectedDayOf(detail);
  if (lines.length === 0 || day === null) return null;
  return (
    <Card size="sm" role="region" aria-labelledby="receipt-awaited-title">
      <CardHeader className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <CardTitle id="receipt-awaited-title">{t('inventory.receipt.arrival.title')}</CardTitle>
        <ExpectedDay date={day} />
      </CardHeader>
      <CardContent className="flex flex-col gap-2">
        <p className="text-[0.8125rem] text-muted-foreground">
          {t('inventory.receipt.arrival.hint')}
        </p>
        <AwaitedLines receiptId={detail.id} lines={lines} />
      </CardContent>
    </Card>
  );
}
