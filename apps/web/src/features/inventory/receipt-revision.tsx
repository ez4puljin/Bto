import { Decimal } from '@tugeel/shared/money';
import { Pencil, Plus, Trash2, X } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { useHasPermission } from '@/app/auth-context';
import { DateInput } from '@/components/date-input';
import { FormField } from '@/components/form';
import { ProblemAlert } from '@/components/problem-alert';
import { StickyActions } from '@/components/sticky-actions';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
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
import { BoxCount } from './receipt-boxes';
import { ReceiptDateHint } from './receipt-date-hint';
import { ProductSearch, WarehouseSelect } from './shared';

const RECEIPT_WAREHOUSES = ['WHOLESALE', 'STORE'] as const;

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
  /** The product's box, to show the typed quantity in boxes; null on an added line. */
  box: ReceiptDetail['lines'][number]['box'];
  /** Base units in one entered unit. */
  factor: string;
}

/** A line's price per entered unit as the receipt shows it (cost holders only). */
function priceOf(line: ReceiptDetail['lines'][number]): string {
  if (line.freeGoods === true) return '';
  if (line.docUnitPrice) return line.docUnitPrice;
  if (!line.docAmount || Number.parseFloat(line.enteredQty) === 0) return '';
  return (Number.parseFloat(line.docAmount) / Number.parseFloat(line.enteredQty)).toFixed(2);
}

/**
 * «Засах» on a posted receipt (ADR-0336, owner 2026-12-11 «Шууд засдаг байна»): shows whether the
 * user may edit; the editing itself happens in the page's own lines card (owner 2026-12-17 «үндсэн
 * цонх дээрээ засвараа хийдэг болго, нэмэлт цонх гарч ирэхгүйгээр»).
 */
export function ReceiptRevisionButton({
  detail,
  onEdit,
}: {
  detail: ReceiptDetail;
  onEdit: () => void;
}) {
  const { t } = useTranslation();
  const canManage = useHasPermission('inventory.receipts.manage');
  if (!canManage || detail.status !== 'POSTED') return null;
  return (
    <Button variant="outline" onClick={onEdit}>
      <Pencil />
      {t('inventory.revision.edit')}
    </Button>
  );
}

const FORM_ID = 'receipt-revision-form';

/**
 * The posted receipt's lines, editable where they stand: quantities, prices (cost holders), the
 * warehouse of a wholesale line, lines taken out or added, the note and the reason, saved at once
 * under the same number; the edit goes into the receipt's «Засварын түүх». A line that did not
 * arrive stays as it is. Its own sticky bar holds «Болих» and «Засвар хадгалах».
 */
export function ReceiptRevisionEditor({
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
  // An office receipt's line can move to another warehouse or hall (owner 2026-12-16, 12-25); a store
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
          box: line.box ?? null,
          factor: line.factorSnapshot,
        };
      }),
  );
  const [reason, setReason] = useState('');
  const [note, setNote] = useState(detail.note ?? '');
  const [docDate, setDocDate] = useState(detail.supplierDocDate ?? '');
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
  const pending = reviseReceipt.isPending || deleteReceipt.isPending;
  const save = (event: FormEvent) => {
    event.preventDefault();
    if (!valid) return;
    const body: ReceiptRevise = {
      reason: reason.trim() === '' ? null : reason.trim(),
      ...(note.trim() === (detail.note ?? '')
        ? {}
        : { note: note.trim() === '' ? null : note.trim() }),
      // The delivery note's date only before the prices (owner 2026-12-18): a costed receipt's
      // bill is already booked on it.
      ...(priced || docDate === (detail.supplierDocDate ?? '')
        ? {}
        : { supplierDocDate: docDate === '' ? null : docDate }),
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
  const baseOf = (row: Row): string => {
    const qty = clean(row.qty);
    if (!isQty(qty)) return '';
    return new Decimal(qty).times(row.factor).toString();
  };

  return (
    <>
      <Card
        role="region"
        aria-labelledby="receipt-revision-title"
        className="ring-2 ring-primary/40"
      >
        <CardHeader>
          <CardTitle id="receipt-revision-title">{t('inventory.revision.title')}</CardTitle>
          <p className="text-[0.8125rem] text-muted-foreground">
            {t('inventory.revision.inlineHint')}
          </p>
        </CardHeader>
        <CardContent>
          <form id={FORM_ID} onSubmit={save} className="@container flex min-w-0 flex-col gap-4">
            {/* The header's text where it is looked for first (owner 2026-12-18 «Засах дарахад
                гүйлгээний утга засах боломжтой болго»); the date only before the prices. */}
            <div className="grid gap-3 @3xl:grid-cols-[12rem_minmax(0,1fr)]">
              <FormField label={t('inventory.receipt.form.date')} htmlFor="receipt-revision-date">
                <DateInput
                  id="receipt-revision-date"
                  value={docDate}
                  disabled={priced}
                  onChange={(value) => setDocDate(value)}
                />
                {priced ? null : (
                  <ReceiptDateHint date={docDate} receivedOn={detail.effectiveDate} />
                )}
              </FormField>
              <FormField label={t('inventory.receipt.form.note')} htmlFor="receipt-revision-note">
                <Input
                  id="receipt-revision-note"
                  value={note}
                  maxLength={500}
                  onChange={(event) => setNote(event.target.value)}
                />
              </FormField>
            </div>
            <div className="min-w-0 overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-10 text-right">
                      {t('inventory.receipt.form.lineNo')}
                    </TableHead>
                    <TableHead className="w-24">{t('inventory.sku')}</TableHead>
                    <TableHead>{t('inventory.product')}</TableHead>
                    {movable ? (
                      <TableHead className="w-52">{t('inventory.warehouse')}</TableHead>
                    ) : null}
                    <TableHead className="w-48 text-right">{t('inventory.qty')}</TableHead>
                    {withPrice ? (
                      <TableHead className="w-40 text-right">
                        {t('inventory.revision.receiptPrice')}
                      </TableHead>
                    ) : null}
                    <TableHead className="w-12">
                      <span className="sr-only">{t('common.actions')}</span>
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((row, index) => (
                    <TableRow key={row.key}>
                      <TableCell className="text-right font-mono text-muted-foreground">
                        {index + 1}
                      </TableCell>
                      <TableCell className="font-mono text-[0.8125rem]">{row.productSku}</TableCell>
                      <TableCell className="whitespace-normal">
                        <span className="font-medium">{row.productName}</span>
                        <BoxCount box={row.box} qtyBase={baseOf(row)} />
                      </TableCell>
                      {movable ? (
                        <TableCell>
                          {row.warehouseId === undefined ? null : (
                            <WarehouseSelect
                              className="w-48"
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
                            aria-label={t('inventory.revision.qtyOf', {
                              product: row.productName,
                            })}
                            inputMode="decimal"
                            className="w-24 text-right"
                            value={row.qty}
                            onChange={(event) => change(row.key, { qty: event.target.value })}
                          />
                          <span className="w-16 text-muted-foreground">{row.unitName}</span>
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
                              className="ml-auto w-32 text-right"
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
                          aria-label={t('inventory.revision.remove', {
                            product: row.productName,
                          })}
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
                      box: null,
                      factor: '1',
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
            <FormField label={t('inventory.revision.reason')} htmlFor="receipt-revision-reason">
              <Input
                id="receipt-revision-reason"
                value={reason}
                maxLength={500}
                onChange={(event) => setReason(event.target.value)}
              />
            </FormField>
            <ProblemAlert problem={action.problem} />
          </form>
        </CardContent>
      </Card>
      <StickyActions>
        <Button type="button" variant="outline" onClick={onClose} disabled={pending}>
          <X />
          {t('common.cancel')}
        </Button>
        <Button
          type="submit"
          form={FORM_ID}
          variant={cancelling ? 'destructive' : 'default'}
          disabled={!valid || pending}
          pending={pending}
        >
          {t(cancelling ? 'inventory.revision.cancelSave' : 'inventory.revision.save')}
        </Button>
      </StickyActions>
    </>
  );
}
