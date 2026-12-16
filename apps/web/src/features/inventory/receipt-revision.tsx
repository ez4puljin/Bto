import { Pencil, Plus, Trash2 } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { useHasPermission } from '@/app/auth-context';
import { FormField } from '@/components/form';
import { ProblemAlert } from '@/components/problem-alert';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import { randomUuid } from '@/lib/uuid';
import { type ReceiptDetail, type ReceiptRevise, useInventoryMutations } from './api';
import { isQty, useWarehouseOptions } from './helpers';
import { ProductSearch, WarehouseSelect } from './shared';

const RECEIPT_WAREHOUSES = ['WHOLESALE'] as const;

const PRICE = /^\d{1,12}(\.\d{1,2})?$/;

interface Row {
  key: string;
  lineId: number | null;
  productUnitId: number;
  productName: string;
  productSku: string;
  unitName: string;
  qty: string;
  /** Per entered unit, VAT included; '' none yet. */
  price: string;
  /** The price as the line had it, to send only what changed. */
  initialPrice: string;
  free: boolean;
  /** Where the line's goods lie; undefined on a new line (it goes to its product's home). */
  warehouseId?: number;
  initialWarehouseId?: number;
}

/** A line's price per entered unit as the receipt shows it (cost holders only). */
function priceOf(line: ReceiptDetail['lines'][number]): string {
  if (line.freeGoods === true) return '';
  if (line.docUnitPrice) return line.docUnitPrice;
  if (!line.docAmount || Number.parseFloat(line.enteredQty) === 0) return '';
  return (Number.parseFloat(line.docAmount) / Number.parseFloat(line.enteredQty)).toFixed(2);
}

/**
 * «Засах» on a posted receipt (ADR-0336, owner 2026-12-11 «Шууд засдаг байна»): quantities, prices
 * (cost holders), lines taken out or added, saved at once under the same number; the edit goes into
 * the receipt's «Засварын түүх». A line that did not arrive stays as it is.
 */
export function ReceiptRevisionButton({ detail }: { detail: ReceiptDetail }) {
  const { t } = useTranslation();
  const canManage = useHasPermission('inventory.receipts.manage');
  const [open, setOpen] = useState(false);
  if (!canManage || detail.status !== 'POSTED') return null;
  return (
    <>
      <Button variant="outline" onClick={() => setOpen(true)}>
        <Pencil />
        {t('inventory.revision.edit')}
      </Button>
      {open ? <ReceiptRevisionDialog detail={detail} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function ReceiptRevisionDialog({
  detail,
  onClose,
}: {
  detail: ReceiptDetail;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const withPrice = useHasPermission('inventory.costs.manage');
  const { reviseReceipt, deleteReceipt } = useInventoryMutations();
  const navigate = useNavigate();
  const action = useAction();
  const [key] = useState(randomUuid);
  // A wholesale receipt's line can move to another warehouse (owner 2026-12-16); a store
  // receiving's lines stay in its store.
  const movable = detail.origin !== 'STORE';
  const warehouses = useWarehouseOptions(RECEIPT_WAREHOUSES).options;
  const empty = detail.lines.filter((line) => Number.parseFloat(line.enteredQty) === 0);
  const [rows, setRows] = useState<Row[]>(() =>
    detail.lines
      .filter((line) => Number.parseFloat(line.enteredQty) > 0)
      .map((line) => {
        const price = withPrice ? priceOf(line) : '';
        return {
          key: randomUuid(),
          lineId: line.id,
          productUnitId: line.productUnitId,
          productName: line.productName,
          productSku: line.productSku,
          unitName: line.unitName,
          qty: line.enteredQty,
          price,
          initialPrice: price,
          free: line.freeGoods ?? false,
          warehouseId: line.warehouseId,
          initialWarehouseId: line.warehouseId,
        };
      }),
  );
  const [reason, setReason] = useState('');
  const [note, setNote] = useState(detail.note ?? '');
  const [adding, setAdding] = useState(false);
  const priced = detail.costingStatus === 'COSTED';
  const change = (rowKey: string, patch: Partial<Row>) =>
    setRows((all) => all.map((row) => (row.key === rowKey ? { ...row, ...patch } : row)));
  const clean = (value: string) => value.trim().replace(',', '.');
  const missingPrice = (row: Row) =>
    priced && row.lineId === null && !row.free && clean(row.price) === '';
  // ADR-0362: every line taken out deletes the receipt for good; it needs to say why.
  const cancelling = rows.length === 0;
  const valid =
    (!cancelling || reason.trim() !== '') &&
    rows.every(
      (row) =>
        isQty(clean(row.qty)) &&
        (clean(row.price) === '' || PRICE.test(clean(row.price))) &&
        !missingPrice(row),
    );
  const save = (event: FormEvent) => {
    event.preventDefault();
    if (!valid) return;
    const body: ReceiptRevise = {
      reason: reason.trim() === '' ? null : reason.trim(),
      ...(note.trim() === (detail.note ?? '')
        ? {}
        : { note: note.trim() === '' ? null : note.trim() }),
      lines: cancelling
        ? []
        : [
            ...rows.map((row) => {
              const price = clean(row.price);
              return {
                lineId: row.lineId,
                productUnitId: row.productUnitId,
                enteredQty: clean(row.qty),
                ...(withPrice && !row.free && price !== '' && price !== clean(row.initialPrice)
                  ? { unitPrice: price }
                  : {}),
                ...(movable &&
                row.warehouseId !== undefined &&
                row.warehouseId !== row.initialWarehouseId
                  ? { warehouseId: row.warehouseId }
                  : {}),
              };
            }),
            // A line that did not arrive is kept as it is.
            ...empty.map((line) => ({
              lineId: line.id,
              productUnitId: line.productUnitId,
              enteredQty: line.enteredQty,
            })),
          ],
    };
    void action.run(async () => {
      if (cancelling) {
        await deleteReceipt.mutateAsync({ id: detail.id, reason: reason.trim() });
        toast.success(t('inventory.revision.cancelled'));
        onClose();
        await navigate('/inventory/receipts');
        return;
      }
      await reviseReceipt.mutateAsync({ id: detail.id, key, body });
      toast.success(t('inventory.revision.saved'));
      onClose();
    });
  };

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent size="xl" closeLabel={t('common.close')}>
        <DialogHeader>
          <DialogTitle>{t('inventory.revision.title')}</DialogTitle>
          <DialogDescription>{t('inventory.revision.receiptHint')}</DialogDescription>
        </DialogHeader>
        <form onSubmit={save} className="flex min-w-0 flex-col gap-4">
          <div className="max-h-[50vh] overflow-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('inventory.product')}</TableHead>
                  {movable ? <TableHead>{t('inventory.warehouse')}</TableHead> : null}
                  <TableHead className="text-right">{t('inventory.qty')}</TableHead>
                  {withPrice ? (
                    <TableHead className="text-right">
                      {t('inventory.revision.receiptPrice')}
                    </TableHead>
                  ) : null}
                  <TableHead className="w-0" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((row) => (
                  <TableRow key={row.key}>
                    <TableCell>
                      <div className="font-medium">{row.productName}</div>
                      <div className="font-mono text-[0.75rem] text-muted-foreground">
                        {row.productSku}
                      </div>
                    </TableCell>
                    {movable ? (
                      <TableCell>
                        {row.warehouseId === undefined ? null : (
                          <WarehouseSelect
                            className="w-44"
                            options={warehouses}
                            value={row.warehouseId}
                            emptyLabel={t('inventory.warehouse')}
                            label={t('inventory.revision.warehouseOf', {
                              product: row.productName,
                            })}
                            onChange={(id) =>
                              id ? change(row.key, { warehouseId: id }) : undefined
                            }
                          />
                        )}
                      </TableCell>
                    ) : null}
                    <TableCell>
                      <span className="flex items-center justify-end gap-1.5">
                        <Input
                          aria-label={t('inventory.revision.qtyOf', { product: row.productName })}
                          inputMode="decimal"
                          className="w-24 text-right"
                          value={row.qty}
                          onChange={(event) => change(row.key, { qty: event.target.value })}
                        />
                        <span className="text-muted-foreground">{row.unitName}</span>
                      </span>
                    </TableCell>
                    {withPrice ? (
                      <TableCell className="text-right">
                        {row.free ? (
                          <span className="text-muted-foreground">
                            {t('inventory.revision.free')}
                          </span>
                        ) : (
                          <Input
                            aria-label={t('inventory.revision.priceOf', {
                              product: row.productName,
                            })}
                            aria-invalid={missingPrice(row) || undefined}
                            inputMode="decimal"
                            className="ml-auto w-28 text-right"
                            value={row.price}
                            onChange={(event) => change(row.key, { price: event.target.value })}
                          />
                        )}
                      </TableCell>
                    ) : null}
                    <TableCell>
                      <Button
                        type="button"
                        size="icon"
                        variant="ghost"
                        aria-label={t('inventory.revision.remove', { product: row.productName })}
                        onClick={() => setRows((all) => all.filter((one) => one.key !== row.key))}
                      >
                        <Trash2 />
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          {adding ? (
            <ProductSearch
              autoFocus
              className="max-w-md"
              onPick={(product) => {
                setRows((all) => [
                  ...all,
                  {
                    key: randomUuid(),
                    lineId: null,
                    productUnitId: product.baseUnit.id,
                    productName: product.name,
                    productSku: product.sku,
                    unitName: product.baseUnit.uomName,
                    qty: '1',
                    price: '',
                    initialPrice: '',
                    free: false,
                  },
                ]);
                setAdding(false);
              }}
            />
          ) : (
            <Button
              type="button"
              variant="outline"
              className="self-start"
              onClick={() => setAdding(true)}
            >
              <Plus />
              {t('inventory.revision.add')}
            </Button>
          )}
          {cancelling ? (
            <p className="text-sm text-danger">{t('inventory.revision.cancelHint')}</p>
          ) : null}
          {rows.some(missingPrice) ? (
            <p className="text-sm text-danger">{t('inventory.revision.priceNeeded')}</p>
          ) : null}
          <FormField label={t('inventory.receipt.form.note')} htmlFor="receipt-revision-note">
            <Input
              id="receipt-revision-note"
              value={note}
              maxLength={500}
              onChange={(event) => setNote(event.target.value)}
            />
          </FormField>
          <FormField label={t('inventory.revision.reason')} htmlFor="receipt-revision-reason">
            <Input
              id="receipt-revision-reason"
              value={reason}
              maxLength={500}
              onChange={(event) => setReason(event.target.value)}
            />
          </FormField>
          <ProblemAlert problem={action.problem} />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button
              type="submit"
              variant={cancelling ? 'destructive' : 'default'}
              disabled={!valid || reviseReceipt.isPending || deleteReceipt.isPending}
              pending={reviseReceipt.isPending || deleteReceipt.isPending}
            >
              {t(cancelling ? 'inventory.revision.cancelSave' : 'inventory.revision.save')}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
