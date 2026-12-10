import { Decimal } from '@tugeel/shared/money';
import { useState } from 'react';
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
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import { cn } from '@/lib/utils';
import { randomUuid } from '@/lib/uuid';
import {
  type BatchWarehouse,
  type SalesBatch,
  useBatchMutations,
  useBatchShelves,
  useSalesBatch,
} from './batches-api';
import { PICK_TONES } from './pick-tones';

/**
 * «Бараа засах» on a batch (owner 2026-12-07): each warehouse's combined product list. One picked
 * total is typed per product (the owner's choice «Нийт тоогоор»): it fills the orders' shares in
 * the batch's order, so a shortage comes off the last orders first and any extra goes to the last
 * one; each share's part shows under the product. One «Батлах» confirms the warehouse's part of
 * every order in the batch (the same request the staff app sends).
 */
export function BatchEditDialog({ id, onClose }: { id: number | null; onClose: () => void }) {
  return (
    <Dialog open={id !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
      {id !== null ? <BatchEditBody key={id} id={id} onClose={onClose} /> : null}
    </Dialog>
  );
}

function BatchEditBody({ id, onClose }: { id: number; onClose: () => void }) {
  const { t } = useTranslation();
  const batch = useSalesBatch(id);
  const warehouses = batch.data?.warehouses ?? [];
  const [chosen, setChosen] = useState<number | null>(null);
  const current =
    warehouses.find((entry) => entry.warehouseId === chosen) ??
    warehouses.find((entry) => entry.status !== 'DONE') ??
    warehouses[0];
  return (
    <DialogContent size="lg" closeLabel={t('common.close')}>
      <DialogHeader>
        <DialogTitle>{t('sales.batch.edit.title', { id })}</DialogTitle>
        <DialogDescription>{t('sales.batch.edit.description')}</DialogDescription>
      </DialogHeader>
      {warehouses.length > 1 ? (
        <div className="flex flex-wrap gap-1.5">
          {warehouses.map((entry) => {
            const tone = PICK_TONES[entry.status];
            return (
              <Button
                key={entry.warehouseId}
                type="button"
                size="sm"
                variant={entry.warehouseId === current?.warehouseId ? 'default' : 'outline'}
                onClick={() => setChosen(entry.warehouseId)}
              >
                <span className={cn('size-2 rounded-full', tone.dot)} aria-hidden />
                {entry.warehouseName}
              </Button>
            );
          })}
        </div>
      ) : null}
      {batch.data && current ? (
        <WarehouseEditor
          key={current.warehouseId}
          batch={batch.data}
          warehouse={current}
          onClose={onClose}
        />
      ) : (
        <p className="text-sm text-muted-foreground">{t('common.loading')}</p>
      )}
    </DialogContent>
  );
}

/** The picked total spread over the shares in order: each up to its ordered quantity, the rest to the last. */
function splitTotal(total: Decimal, caps: readonly Decimal[]): Decimal[] {
  let left = total;
  const result = caps.map((cap) => {
    const part = Decimal.max(new Decimal(0), Decimal.min(cap, left));
    left = left.minus(part);
    return part;
  });
  if (left.gt(0) && result.length > 0) {
    result[result.length - 1] = (result.at(-1) ?? new Decimal(0)).plus(left);
  }
  return result;
}

function parse(value: string | undefined): Decimal | null {
  try {
    // Commas and spaces only group thousands («1,200» is 1200); the decimal point is «.».
    const parsed = new Decimal((value ?? '').replace(/[,\s]/g, ''));
    return parsed.isNeg() ? null : parsed;
  } catch {
    return null;
  }
}

function WarehouseEditor({
  batch,
  warehouse,
  onClose,
}: {
  batch: SalesBatch;
  warehouse: BatchWarehouse;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const mutations = useBatchMutations();
  const action = useAction();
  const [key, setKey] = useState(randomUuid);
  const shelves = useBatchShelves(batch.id, [warehouse.warehouseId]);
  const orders = new Map(batch.orders.map((order, index) => [order.id, { order, index }]));
  const rank = (orderId: number) => orders.get(orderId)?.index ?? 0;
  const products = warehouse.products.map((product) => ({
    product,
    open: product.shares
      .filter((share) => share.qtyPicked === null)
      .sort((a, b) => rank(a.orderId) - rank(b.orderId)),
  }));
  const [totals, setTotals] = useState<Record<number, string>>(() =>
    Object.fromEntries(
      products
        .filter(({ open }) => open.length > 0)
        .map(({ product, open }) => [
          product.productId,
          // Plain digits in the field: a grouped «1,200» was read back as 1.2 (owner 2026-12-07).
          open
            .reduce(
              (sum, share) => sum.plus(share.qtyPickedBefore ?? share.qtyBase),
              new Decimal(0),
            )
            .toFixed(),
        ]),
    ),
  );
  const binOf = (productId: number) =>
    shelves.data?.get(warehouse.warehouseId)?.find((info) => info.productId === productId)
      ?.proposedBinId ?? 0;
  const splits = new Map(
    products.map(({ product, open }) => {
      const total = parse(totals[product.productId]);
      const parts = total
        ? splitTotal(
            total,
            open.map((share) => new Decimal(share.qtyBase)),
          )
        : null;
      return [product.productId, parts] as const;
    }),
  );
  const openCount = products.reduce((sum, { open }) => sum + open.length, 0);
  const valid = products.every(
    ({ product, open }) => open.length === 0 || splits.get(product.productId) !== null,
  );
  const confirm = () =>
    void action.run(async () => {
      await mutations.pick.mutateAsync({
        id: batch.id,
        warehouseId: warehouse.warehouseId,
        key,
        lines: products.flatMap(({ product, open }) => {
          const parts = splits.get(product.productId) ?? [];
          return open.map((share, index) => ({
            lineId: share.lineId,
            qty: (parts[index] ?? new Decimal(0)).toFixed(),
            binId: binOf(product.productId),
          }));
        }),
      });
      setKey(randomUuid());
      toast.success(t('sales.batch.edit.done', { warehouse: warehouse.warehouseName }));
      onClose();
    });
  return (
    <>
      <ProblemAlert problem={action.problem} />
      <div className="max-h-[55vh] overflow-y-auto rounded-md border border-border">
        <table className="w-full text-sm">
          <thead className="sticky top-0 bg-muted text-xs text-muted-foreground">
            <tr>
              <th className="px-2 py-1.5 text-left font-medium">{t('sales.batch.edit.product')}</th>
              <th className="px-2 py-1.5 text-right font-medium">
                {t('sales.batch.edit.ordered')}
              </th>
              <th className="w-28 px-2 py-1.5 text-right font-medium">
                {t('sales.batch.edit.picked')}
              </th>
            </tr>
          </thead>
          {products.map(({ product, open }) => {
            const parts = splits.get(product.productId);
            return (
              <tbody key={product.productId} className="border-t border-border">
                <tr className="bg-muted/40">
                  <td className="px-2 py-1.5">
                    <span className="mr-1.5 font-mono text-xs text-muted-foreground">
                      {product.productSku}
                    </span>
                    <span className="font-medium">{product.productName}</span>
                  </td>
                  <td className="px-2 py-1.5 text-right font-mono font-semibold whitespace-nowrap">
                    {`${formatQty(product.qtyBase)} ${product.baseUnitName}`}
                  </td>
                  <td className="px-2 py-1.5 text-right">
                    {open.length > 0 ? (
                      <Input
                        aria-label={`${t('sales.batch.edit.picked')}: ${product.productName}`}
                        inputMode="decimal"
                        className={cn(
                          'ml-auto h-8 w-24 text-right font-mono',
                          parts === null && 'border-destructive',
                        )}
                        value={totals[product.productId] ?? ''}
                        onChange={(event) =>
                          setTotals((all) => ({ ...all, [product.productId]: event.target.value }))
                        }
                      />
                    ) : (
                      <span className="font-mono text-xs">
                        {formatQty(product.qtyPicked ?? '0')}
                      </span>
                    )}
                  </td>
                </tr>
                {product.shares.map((share) => {
                  const entry = orders.get(share.orderId);
                  const at = open.findIndex((item) => item.lineId === share.lineId);
                  const part =
                    share.qtyPicked !== null
                      ? share.qtyPicked
                      : at >= 0 && parts
                        ? (parts[at]?.toFixed() ?? '0')
                        : null;
                  const short = part !== null && new Decimal(part).lt(share.qtyBase);
                  return (
                    <tr key={share.lineId} className="text-xs">
                      <td className="py-1 pr-2 pl-6">
                        {t('sales.batch.edit.share', {
                          index: (entry?.index ?? 0) + 1,
                          name: entry?.order.customerName ?? '',
                          number: entry?.order.number ?? share.orderId,
                        })}
                      </td>
                      <td className="px-2 py-1 text-right font-mono whitespace-nowrap">
                        {`${formatQty(share.qtyBase)} ${product.baseUnitName}`}
                      </td>
                      <td
                        className={cn(
                          'px-2 py-1 text-right font-mono',
                          short && 'font-semibold text-destructive',
                        )}
                      >
                        {part === null ? '' : formatQty(part)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            );
          })}
        </table>
      </div>
      <DialogFooter className="items-center">
        <span className="mr-auto text-xs text-muted-foreground">
          {openCount === 0
            ? t('sales.batch.edit.allDone')
            : t('sales.batch.edit.hint', { warehouse: warehouse.warehouseName })}
        </span>
        <Button variant="outline" onClick={onClose}>
          {t('common.cancel')}
        </Button>
        <Button disabled={openCount === 0 || !valid || mutations.pick.isPending} onClick={confirm}>
          {t('sales.batch.edit.confirm')}
        </Button>
      </DialogFooter>
    </>
  );
}
