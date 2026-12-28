import type { PipelineKind } from '@tugeel/shared/sales';
import { type Dispatch, type SetStateAction, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ProblemAlert } from '@/components/problem-alert';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { formatQty } from '@/lib/money';
import { problemFromError } from '@/lib/problem';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import { cn } from '@/lib/utils';
import { randomUuid } from '@/lib/uuid';
import {
  type CountRow,
  countRow,
  countSummary,
  isTakenOff,
  parseCount,
  toggledCount,
  type TypedCount,
} from './batch-counts';
import { inSheetOrder, shelfCodeOf } from './batch-items';
import {
  type BatchPickInfo,
  type BatchWarehouse,
  type SalesBatch,
  useBatchMutations,
  useBatchShelves,
  useSalesBatch,
} from './batches-api';
import { toNextCount } from './count-focus';
import { ordererOf } from './orderer';
import { PICK_TONES } from './pick-tones';

/** What was typed for each product of a warehouse; a product nobody touched is not in it. */
type WarehouseCounts = Readonly<Record<number, TypedCount>>;
const NOTHING_TYPED: WarehouseCounts = {};

/**
 * «Бараа засах» on a batch (owner 2026-12-07): each warehouse's combined product list, in the order
 * and with the row numbers of its printed sheet (owner 2026-12-26), so the counts are typed down
 * the paper. One picked total is typed per product (the owner's choice «Нийт тоогоор»): it fills
 * the orders' shares in the batch's order, so a shortage comes off the last orders first and any
 * extra goes to the last one; each share's part shows under the product. «Хасах» makes it 0. One
 * «Батлах» confirms the warehouse's part of every order in the batch (the same request the staff
 * app sends).
 */
export function BatchEditDialog({
  id,
  warehouseId = null,
  kind,
  onClose,
}: {
  id: number | null;
  /** The warehouse it opens on; left out, the first one not done. */
  warehouseId?: number | null;
  /** Its board's kind: a transfer's orders are named by who entered them. */
  kind: PipelineKind;
  onClose: () => void;
}) {
  return (
    <Dialog open={id !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
      {id !== null ? (
        <BatchEditBody key={id} id={id} first={warehouseId} kind={kind} onClose={onClose} />
      ) : null}
    </Dialog>
  );
}

function BatchEditBody({
  id,
  first,
  kind,
  onClose,
}: {
  id: number;
  first: number | null;
  kind: PipelineKind;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const batch = useSalesBatch(id);
  const warehouses = batch.data?.warehouses ?? [];
  const shelves = useBatchShelves(
    id,
    warehouses.map((entry) => entry.warehouseId),
  );
  const [chosen, setChosen] = useState(first);
  // By warehouse: what was typed for one stays while another is looked at.
  const [typed, setTyped] = useState<Readonly<Record<number, WarehouseCounts>>>({});
  const touched = (warehouseId: number) => Object.keys(typed[warehouseId] ?? {}).length > 0;
  const current =
    warehouses.find((entry) => entry.warehouseId === chosen) ??
    warehouses.find((entry) => entry.status !== 'DONE') ??
    warehouses[0];
  // The rows stand in the sheet's order from the start: they wait for the shelves it goes by.
  const loading = batch.isPending || (warehouses.length > 0 && shelves.isPending);
  const confirmed = (warehouseId: number) => {
    setTyped(({ [warehouseId]: _confirmed, ...rest }) => rest);
    const waiting = warehouses.find(
      (entry) => entry.warehouseId !== warehouseId && touched(entry.warehouseId),
    );
    if (waiting) setChosen(waiting.warehouseId);
    else onClose();
  };
  return (
    <DialogContent
      size="xl"
      className="flex max-h-[calc(100dvh-3rem)] flex-col"
      closeLabel={t('common.close')}
      dirty={warehouses.some((entry) => touched(entry.warehouseId))}
    >
      <DialogHeader>
        <DialogTitle>{t('sales.batch.edit.title', { id })}</DialogTitle>
        <DialogDescription>{t('sales.batch.edit.description')}</DialogDescription>
      </DialogHeader>
      <ProblemAlert
        problem={problemFromError(batch.error ?? shelves.error)}
        onRetry={() => (batch.error ? batch.refetch() : shelves.refetch())}
      />
      {warehouses.length > 1 ? (
        <div className="flex flex-wrap gap-1.5">
          {warehouses.map((entry) => {
            const tone = PICK_TONES[entry.status];
            const shown = entry.warehouseId === current?.warehouseId;
            return (
              <Button
                key={entry.warehouseId}
                type="button"
                size="sm"
                variant={shown ? 'default' : 'outline'}
                aria-pressed={shown}
                onClick={() => setChosen(entry.warehouseId)}
              >
                <span className={cn('size-2 rounded-full', tone.dot)} aria-hidden />
                {entry.warehouseName}
              </Button>
            );
          })}
        </div>
      ) : null}
      {loading ? (
        <p className="text-sm text-muted-foreground">{t('common.loading')}</p>
      ) : batch.data && current ? (
        <WarehouseEditor
          key={current.warehouseId}
          batch={batch.data}
          warehouse={current}
          kind={kind}
          shelves={shelves.data?.get(current.warehouseId) ?? null}
          typed={typed[current.warehouseId] ?? NOTHING_TYPED}
          onTyped={(change) =>
            setTyped((all) => {
              const mine = all[current.warehouseId] ?? NOTHING_TYPED;
              const next = typeof change === 'function' ? change(mine) : change;
              return { ...all, [current.warehouseId]: next };
            })
          }
          onConfirmed={() => confirmed(current.warehouseId)}
          onClose={onClose}
        />
      ) : null}
    </DialogContent>
  );
}

function WarehouseEditor({
  batch,
  warehouse,
  kind,
  shelves,
  typed,
  onTyped,
  onConfirmed,
  onClose,
}: {
  batch: SalesBatch;
  warehouse: BatchWarehouse;
  kind: PipelineKind;
  /** Null when they could not be read: the rows show, but nothing is confirmed without them. */
  shelves: readonly BatchPickInfo[] | null;
  typed: WarehouseCounts;
  onTyped: Dispatch<SetStateAction<WarehouseCounts>>;
  onConfirmed: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const mutations = useBatchMutations();
  const action = useAction();
  const [key, setKey] = useState(randomUuid);
  const orders = new Map(batch.orders.map((order, index) => [order.id, { ...order, index }]));
  // Numbered as on the sheet: the orderers of this warehouse alone.
  const numberOf = new Map(warehouse.orderIds.map((orderId, index) => [orderId, index + 1]));
  const rows = inSheetOrder(warehouse.products, (productId) =>
    shelfCodeOf(shelves ?? [], productId),
  ).map((product) =>
    countRow(product, (orderId) => orders.get(orderId)?.index ?? 0, typed[product.productId]),
  );
  const orderer = (orderId: number) => {
    const order = orders.get(orderId);
    return t('sales.batch.edit.share', {
      index: numberOf.get(orderId) ?? '',
      name: order ? ordererOf(order, kind) : '',
      number: order?.number ?? orderId,
    });
  };
  const openCount = rows.filter((row) => row.open.length > 0).length;
  const valid = rows.every((row) => row.open.length === 0 || row.parts !== null);
  const summary = countSummary(rows);
  const set = (productId: number, count: TypedCount) =>
    onTyped((all) => ({ ...all, [productId]: count }));
  const confirm = () =>
    void action.run(async () => {
      await mutations.pick.mutateAsync({
        id: batch.id,
        warehouseId: warehouse.warehouseId,
        key,
        lines: rows.flatMap(({ product, open, parts }) => {
          // 0: a product with no stock has no shelf; the server takes it from the receiving area.
          const binId =
            shelves?.find((info) => info.productId === product.productId)?.proposedBinId ?? 0;
          return open.map((share, index) => ({
            lineId: share.lineId,
            qty: parts?.[index]?.toFixed() ?? '0',
            binId,
          }));
        }),
      });
      setKey(randomUuid());
      toast.success(t('sales.batch.edit.done', { warehouse: warehouse.warehouseName }));
      onConfirmed();
    });
  return (
    <>
      <ProblemAlert problem={action.problem} />
      <div className="relative min-h-0 flex-1 overflow-y-auto rounded-md border border-border">
        <table className="w-full text-sm">
          <thead className="sticky top-0 z-10 bg-muted text-xs text-muted-foreground">
            <tr>
              <th className="w-px py-1.5 pr-1 pl-2 text-right font-medium">
                {t('sales.batch.sheet.columns.no')}
              </th>
              <th className="px-2 py-1.5 text-left font-medium">{t('sales.batch.edit.product')}</th>
              <th className="px-2 py-1.5 text-right font-medium">
                {t('sales.batch.edit.ordered')}
              </th>
              <th className="px-2 py-1.5 text-right font-medium">{t('sales.batch.edit.picked')}</th>
              {/* Room for the longer of its two words: the counts stay put when it is pressed. */}
              <th className="w-30 px-2 py-1.5" />
            </tr>
          </thead>
          {rows.map((row, index) => (
            <ProductRows
              key={row.product.productId}
              no={index + 1}
              row={row}
              orderer={orderer}
              onText={(text) => set(row.product.productId, { text })}
              onToggle={() =>
                set(row.product.productId, toggledCount(row, typed[row.product.productId]))
              }
            />
          ))}
        </table>
      </div>
      <DialogFooter className="items-center">
        <div className="mr-auto text-xs text-muted-foreground">
          {openCount === 0 ? (
            t('sales.batch.edit.allDone')
          ) : (
            <>
              <p className="flex flex-wrap gap-x-2 text-sm" aria-live="polite">
                <span>{t('sales.pick.lineCount', { count: summary.products })}</span>
                {summary.off > 0 ? (
                  <span className="font-medium text-destructive">
                    {t('sales.batch.edit.takenOff', { count: summary.off })}
                  </span>
                ) : null}
                {summary.changed > 0 ? (
                  <span className="font-medium text-warning">
                    {t('sales.batch.edit.otherCount', { count: summary.changed })}
                  </span>
                ) : null}
              </p>
              <p>{t('sales.batch.edit.hint', { warehouse: warehouse.warehouseName })}</p>
            </>
          )}
        </div>
        <Button variant="outline" onClick={onClose}>
          {t('common.cancel')}
        </Button>
        <Button
          data-pick-confirm
          disabled={openCount === 0 || !valid || shelves === null}
          pending={mutations.pick.isPending}
          onClick={confirm}
        >
          {t('sales.batch.edit.confirm')}
        </Button>
      </DialogFooter>
    </>
  );
}

/** A product with its count and «Хасах», and under it each orderer's part. */
function ProductRows({
  no,
  row,
  orderer,
  onText,
  onToggle,
}: {
  /** Its row on the sheet. */
  no: number;
  row: CountRow;
  orderer: (orderId: number) => string;
  onText: (text: string) => void;
  onToggle: () => void;
}) {
  const { t } = useTranslation();
  const { product, open, parts } = row;
  const off = isTakenOff(row);
  const partOf = new Map(open.map((share, index) => [share.lineId, parts?.[index]?.toFixed()]));
  return (
    <tbody className={cn('border-t border-border', off && 'bg-danger-soft')}>
      <tr className={cn(!off && 'bg-muted/40 has-[input:focus]:bg-secondary')}>
        <td className="py-1 pr-1 pl-2 text-right font-mono text-xs text-muted-foreground">{no}</td>
        <td className="px-2 py-1">
          <span className="mr-1.5 font-mono text-xs text-muted-foreground">
            {product.productSku}
          </span>
          <span className={cn('font-medium', off && 'text-destructive line-through')}>
            {product.productName}
          </span>
        </td>
        <td className="px-2 py-1 text-right font-mono font-semibold whitespace-nowrap">
          {`${formatQty(product.qtyBase)} ${product.baseUnitName}`}
        </td>
        <td className="px-2 py-1 text-right">
          {open.length > 0 ? (
            <Input
              data-pick-count
              aria-label={`${t('sales.batch.edit.picked')}: ${product.productName}`}
              aria-invalid={parts === null || undefined}
              inputMode="decimal"
              autoComplete="off"
              className={cn(
                'ml-auto h-8 w-24 text-right font-mono',
                off && 'font-semibold text-destructive',
              )}
              value={row.text}
              onChange={(event) => onText(event.target.value)}
              // The count stands filled in: what is typed takes its place.
              onFocus={(event) => event.currentTarget.select()}
              onKeyDown={(event) => {
                if (event.key !== 'Enter') return;
                event.preventDefault();
                toNextCount(event.currentTarget, '[data-slot=dialog-content]');
              }}
            />
          ) : (
            <span className="font-mono text-xs">{formatQty(product.qtyPicked ?? '0')}</span>
          )}
        </td>
        <td className="py-1 pr-2">
          {open.length > 0 ? (
            <Button
              type="button"
              size="xs"
              variant="outline"
              // Tab goes from count to count: a 0 typed there does the same.
              tabIndex={-1}
              className={
                off
                  ? 'border-success text-success hover:bg-success-soft'
                  : 'border-destructive text-destructive hover:bg-danger-soft'
              }
              aria-label={`${t(off ? 'sales.lineEdit.restore' : 'sales.lineEdit.exclude')}: ${product.productName}`}
              title={off ? undefined : t('sales.pick.outOfStock')}
              onClick={onToggle}
            >
              {t(off ? 'sales.lineEdit.restore' : 'sales.lineEdit.exclude')}
            </Button>
          ) : null}
        </td>
      </tr>
      {product.shares.map((share) => {
        const part = share.qtyPicked ?? partOf.get(share.lineId) ?? null;
        const short = part !== null && parseCount(part)?.lt(share.qtyBase);
        return (
          <tr key={share.lineId} className="text-xs">
            <td />
            <td className="py-0.5 pr-2 pl-4">{orderer(share.orderId)}</td>
            <td className="px-2 py-0.5 text-right font-mono whitespace-nowrap">
              {`${formatQty(share.qtyBase)} ${product.baseUnitName}`}
            </td>
            <td
              className={cn(
                'px-2 py-0.5 text-right font-mono',
                short && 'font-semibold text-destructive',
              )}
            >
              {part === null ? '' : formatQty(part)}
            </td>
            <td />
          </tr>
        );
      })}
    </tbody>
  );
}
