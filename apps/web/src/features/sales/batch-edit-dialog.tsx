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
 * «Бараа засах» on a batch (owner 2026-12-07): each warehouse's combined product list, every
 * product with each order's share under it; the picked count is typed per share and one «Батлах»
 * confirms the warehouse's part of every order in the batch (the same request the staff app sends).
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
  const open = warehouse.products.flatMap((product) =>
    product.shares.filter((share) => share.qtyPicked === null),
  );
  const [counts, setCounts] = useState<Record<number, string>>(() =>
    Object.fromEntries(open.map((share) => [share.lineId, formatQty(share.qtyApproved)])),
  );
  const binOf = (productId: number) =>
    shelves.data?.get(warehouse.warehouseId)?.find((info) => info.productId === productId)
      ?.proposedBinId ?? 0;
  const valid = open.every((share) => {
    try {
      return !new Decimal((counts[share.lineId] ?? '').replace(',', '.').trim() || 'x').isNeg();
    } catch {
      return false;
    }
  });
  const confirm = () =>
    void action.run(async () => {
      await mutations.pick.mutateAsync({
        id: batch.id,
        warehouseId: warehouse.warehouseId,
        key,
        lines: warehouse.products.flatMap((product) =>
          product.shares
            .filter((share) => share.qtyPicked === null)
            .map((share) => ({
              lineId: share.lineId,
              qty: new Decimal((counts[share.lineId] ?? '0').replace(',', '.').trim()).toFixed(),
              binId: binOf(product.productId),
            })),
        ),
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
          {warehouse.products.map((product) => (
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
                <td />
              </tr>
              {product.shares.map((share) => {
                const entry = orders.get(share.orderId);
                const done = share.qtyPicked !== null;
                return (
                  <tr key={share.lineId}>
                    <td className="py-1 pr-2 pl-6 text-xs">
                      {t('sales.batch.edit.share', {
                        index: (entry?.index ?? 0) + 1,
                        name: entry?.order.customerName ?? '',
                        number: entry?.order.number ?? share.orderId,
                      })}
                    </td>
                    <td className="px-2 py-1 text-right font-mono text-xs whitespace-nowrap">
                      {`${formatQty(share.qtyBase)} ${product.baseUnitName}`}
                    </td>
                    <td className="px-2 py-1 text-right">
                      {done ? (
                        <span className="font-mono text-xs">{formatQty(share.qtyPicked ?? '0')}</span>
                      ) : (
                        <Input
                          aria-label={`${t('sales.batch.edit.picked')}: ${product.productName}`}
                          inputMode="decimal"
                          className="ml-auto h-8 w-24 text-right font-mono"
                          value={counts[share.lineId] ?? ''}
                          onChange={(event) =>
                            setCounts((all) => ({ ...all, [share.lineId]: event.target.value }))
                          }
                        />
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          ))}
        </table>
      </div>
      <DialogFooter className="items-center">
        <span className="mr-auto text-xs text-muted-foreground">
          {open.length === 0
            ? t('sales.batch.edit.allDone')
            : t('sales.batch.edit.hint', { warehouse: warehouse.warehouseName })}
        </span>
        <Button variant="outline" onClick={onClose}>
          {t('common.cancel')}
        </Button>
        <Button
          disabled={open.length === 0 || !valid || mutations.pick.isPending}
          onClick={confirm}
        >
          {t('sales.batch.edit.confirm')}
        </Button>
      </DialogFooter>
    </>
  );
}
