import { Decimal } from '@tugeel/shared/money';
import { businessDate } from '@tugeel/shared/time';
import { Pencil, Plus, Trash2, X } from 'lucide-react';
import { type FormEvent, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { useHasPermission } from '@/app/auth-context';
import { DateInput } from '@/components/date-input';
import { FormField } from '@/components/form';
import { MoneyInput } from '@/components/money-input';
import { NativeSelect } from '@/components/native-select';
import { ProblemAlert } from '@/components/problem-alert';
import { StickyActions } from '@/components/sticky-actions';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import {
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { SupplierSelect } from '@/features/partners/party-select';
import type { PickedSupplier } from '@/features/partners/supplier-picker';
import { formatMnt, formatQty } from '@/lib/money';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import { useNarrowerThan } from '@/lib/use-narrower-than';
import { cn } from '@/lib/utils';
import { randomUuid } from '@/lib/uuid';
import {
  type ReceiptDetail,
  type ReceiptRevise,
  useInventoryMutations,
  useReceiptDeletion,
} from './api';
import { useWarehouseOptions } from './helpers';
import { BoxCount } from './receipt-boxes';
import { ReceiptDateHint } from './receipt-date-hint';
import { ReceiptDeletionPreview } from './receipt-deletion';
import {
  baseOf,
  cleanNumber,
  figuresOf,
  moneyValid,
  qtyOf,
  type RevisionRow,
  revisionTotals,
  rowOf,
  typedFigure,
  unitChangeOf,
  withQty,
  withUnit,
} from './receipt-revision-rows';
import { ProductSearch, WarehouseSelect } from './shared';

const RECEIPT_WAREHOUSES = ['WHOLESALE', 'STORE'] as const;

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

/** The lines' box in rem under which a line's code and warehouse stand under its product. */
const COLUMNS_FROM = 68;

/**
 * The posted receipt's lines, editable where they stand: quantities, their unit, prices or amounts
 * (cost holders), the warehouse of a wholesale line, lines taken out or added, the supplier
 * (ADR-0430), the date, the note
 * and the reason (always asked, owner 2026-12-28), saved at once under the same number; the edit
 * goes into the receipt's «Засварын түүх». The totals at the foot follow the typing. A line that
 * did not arrive stays as it is. Its own sticky bar holds «Болих» and «Засвар хадгалах».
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
  const [rows, setRows] = useState<RevisionRow[]>(() =>
    detail.lines
      .filter((line) => Number.parseFloat(line.enteredQty) > 0)
      .map((line) => rowOf(line, randomUuid(), withPrice)),
  );
  const [reason, setReason] = useState('');
  const [reasonAsked, setReasonAsked] = useState(false);
  const reasonInput = useRef<HTMLInputElement>(null);
  const [note, setNote] = useState(detail.note ?? '');
  const [docDate, setDocDate] = useState(detail.supplierDocDate ?? '');
  const [supplier, setSupplier] = useState<PickedSupplier | null>({
    id: detail.supplierId,
    code: detail.supplierCode,
    name: detail.supplierName,
  });
  const [adding, setAdding] = useState(false);
  const priced = detail.costingStatus === 'COSTED';
  const change = (rowKey: string, patch: (row: RevisionRow) => RevisionRow) =>
    setRows((all) => all.map((row) => (row.key === rowKey ? patch(row) : row)));
  const missingPrice = (row: RevisionRow) =>
    priced && row.source === null && !row.free && cleanNumber(row.text) === '';
  // ADR-0362: every line taken out deletes the receipt for good; it needs to say why.
  const cancelling = rows.length === 0;
  // ADR-0434: goods sold or moved on since are shown first, and the deleting allowed by a tick.
  const deletion = useReceiptDeletion(detail.id, cancelling);
  const [allowed, setAllowed] = useState(false);
  const goodsUsed = deletion.data?.goodsUsed === true;
  const deletionReady = deletion.data !== undefined && !deletion.isError && (!goodsUsed || allowed);
  const noReason = reason.trim() === '';
  const dateChanged = docDate !== (detail.supplierDocDate ?? '');
  const newSupplier = supplier !== null && supplier.id !== detail.supplierId ? supplier : null;
  // The bill of a priced receipt is in the books: they take no date after today (ADR-0419).
  const futureDate = priced && dateChanged && docDate > businessDate();
  const valid =
    (!cancelling || (!noReason && deletionReady)) &&
    !futureDate &&
    supplier !== null &&
    rows.every((row) => qtyOf(row) !== null && moneyValid(row) && !missingPrice(row));
  const pending = reviseReceipt.isPending || deleteReceipt.isPending;
  const save = (event: FormEvent) => {
    event.preventDefault();
    if (!valid) return;
    if (noReason) {
      setReasonAsked(true);
      reasonInput.current?.focus();
      return;
    }
    const body: ReceiptRevise = {
      reason: reason.trim(),
      ...(note.trim() === (detail.note ?? '')
        ? {}
        : { note: note.trim() === '' ? null : note.trim() }),
      ...(newSupplier ? { supplierId: newSupplier.id } : {}),
      ...(dateChanged ? { supplierDocDate: docDate === '' ? null : docDate } : {}),
      lines: [
        ...rows.map((row) => ({
          lineId: row.lineId,
          productUnitId: row.unit.id,
          enteredQty: cleanNumber(row.qty),
          ...(withPrice ? typedFigure(row) : {}),
          ...(movable && row.warehouseId !== undefined && row.warehouseId !== row.initialWarehouseId
            ? { warehouseId: row.warehouseId }
            : {}),
        })),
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
        try {
          await deleteReceipt.mutateAsync({
            id: detail.id,
            reason: reason.trim(),
            ...(goodsUsed ? { goodsUsed: true } : {}),
          });
        } catch (error) {
          // Something may have left the shelf since: the numbers to agree to are the new ones.
          setAllowed(false);
          void deletion.refetch();
          throw error;
        }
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
  const totals = revisionTotals(rows, detail.discounts);
  const discounted = totals.discount === null || totals.discount.gt(0);
  const [linesBox, setLinesBox] = useState<HTMLDivElement | null>(null);
  // A till PC and an upright tablet: every box to type in stays in view (ADR-0201).
  const narrow = useNarrowerThan(linesBox, COLUMNS_FROM);
  /** The columns before the quantity: the number, the product and, where wide, its code and place. */
  const leading = narrow ? 2 : movable ? 4 : 3;
  const placeOf = (row: RevisionRow) =>
    row.warehouseId === undefined ? null : (
      <WarehouseSelect
        className={narrow ? 'mt-1 w-full max-w-48' : 'w-44'}
        options={warehouses}
        value={row.warehouseId}
        emptyLabel={t('inventory.warehouse')}
        label={t('inventory.revision.warehouseOf', { product: row.productName })}
        onChange={(id) =>
          id ? change(row.key, (one) => ({ ...one, warehouseId: id })) : undefined
        }
      />
    );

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
            {t('inventory.revision.inlineHint')} {t('inventory.revision.inlineHintMore')}
          </p>
        </CardHeader>
        <CardContent>
          <form id={FORM_ID} onSubmit={save} className="@container flex min-w-0 flex-col gap-4">
            {/* The header's text where it is looked for first (owner 2026-12-18 «Засах дарахад
                гүйлгээний утга засах боломжтой болго»); the date of a priced receipt too (ADR-0419). */}
            <div className="grid gap-3 @3xl:grid-cols-[minmax(0,1fr)_14rem] @6xl:grid-cols-[minmax(0,1fr)_14rem_minmax(0,1fr)]">
              <FormField
                label={t('inventory.receipts.supplier')}
                htmlFor="receipt-revision-supplier"
                error={supplier === null ? 'validation.required' : undefined}
              >
                <SupplierSelect
                  id="receipt-revision-supplier"
                  value={supplier}
                  invalid={supplier === null}
                  onChange={setSupplier}
                />
                {newSupplier ? (
                  <span role="status" className="text-xs text-muted-foreground">
                    {t(
                      priced
                        ? 'inventory.revision.supplierMoves'
                        : 'inventory.revision.supplierChanges',
                      { before: detail.supplierName, after: newSupplier.name },
                    )}
                  </span>
                ) : null}
              </FormField>
              <FormField
                label={t('inventory.receipt.form.date')}
                htmlFor="receipt-revision-date"
                error={futureDate ? 'validation.notFuture' : undefined}
              >
                <DateInput
                  id="receipt-revision-date"
                  value={docDate}
                  {...(priced ? { max: businessDate() } : {})}
                  onChange={setDocDate}
                />
                <ReceiptDateHint date={docDate} receivedOn={detail.effectiveDate} />
                {priced && dateChanged && !futureDate ? (
                  <span role="status" className="text-xs text-muted-foreground">
                    {t('inventory.revision.dateMoves')}
                  </span>
                ) : null}
              </FormField>
              <div className="@3xl:col-span-2 @6xl:col-span-1">
                <FormField label={t('inventory.receipt.form.note')} htmlFor="receipt-revision-note">
                  <Input
                    id="receipt-revision-note"
                    value={note}
                    maxLength={500}
                    onChange={(event) => setNote(event.target.value)}
                  />
                </FormField>
              </div>
            </div>
            <div ref={setLinesBox} className="min-w-0 overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead
                      className={cn('text-right', narrow ? 'w-8 px-1 first:pl-1.5' : 'w-10')}
                    >
                      {t('inventory.receipt.form.lineNo')}
                    </TableHead>
                    {narrow ? null : <TableHead className="w-24">{t('inventory.sku')}</TableHead>}
                    <TableHead>{t('inventory.product')}</TableHead>
                    {movable && !narrow ? (
                      <TableHead className="w-48">{t('inventory.warehouse')}</TableHead>
                    ) : null}
                    <TableHead className={cn('text-right', narrow ? 'px-1.5' : 'w-52')}>
                      {t('inventory.qty')}
                    </TableHead>
                    {withPrice ? (
                      <>
                        <TableHead className={cn('text-right', narrow ? 'px-1.5' : 'w-32')}>
                          {t(
                            narrow
                              ? 'inventory.receipt.form.unitPrice'
                              : 'inventory.revision.receiptPrice',
                          )}
                        </TableHead>
                        <TableHead className={cn('text-right', narrow ? 'px-1.5' : 'w-36')}>
                          {t('inventory.receipt.form.amount')}
                        </TableHead>
                      </>
                    ) : null}
                    <TableHead className="w-12">
                      <span className="sr-only">{t('common.actions')}</span>
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((row, index) => (
                    // Lines stand from the top: what a unit does is told under its box alone.
                    <TableRow key={row.key} className="[&>td]:align-top">
                      <TableCell
                        className={cn(
                          'pt-4 text-right font-mono text-muted-foreground',
                          narrow && 'px-1 first:pl-1.5',
                        )}
                      >
                        {index + 1}
                      </TableCell>
                      {narrow ? null : (
                        <TableCell className="pt-4 font-mono text-[0.8125rem]">
                          {row.productSku}
                        </TableCell>
                      )}
                      <TableCell className="min-w-36 whitespace-normal">
                        {narrow ? (
                          <span className="block font-mono text-xs text-muted-foreground">
                            {row.productSku}
                          </span>
                        ) : null}
                        <span className="font-medium">{row.productName}</span>
                        <BoxCount box={row.box} qtyBase={baseOf(row)?.toFixed() ?? ''} />
                        {movable && narrow ? placeOf(row) : null}
                      </TableCell>
                      {movable && !narrow ? <TableCell>{placeOf(row)}</TableCell> : null}
                      <TableCell className={cn('whitespace-normal', narrow && 'px-1.5')}>
                        <QtyCell
                          row={row}
                          narrow={narrow}
                          change={(patch) => change(row.key, patch)}
                        />
                      </TableCell>
                      {withPrice ? (
                        <MoneyCells
                          row={row}
                          narrow={narrow}
                          missing={missingPrice(row)}
                          change={(patch) => change(row.key, patch)}
                        />
                      ) : null}
                      <TableCell className={narrow ? 'px-1 last:pr-1' : undefined}>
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
                {cancelling ? null : (
                  <TableFooter>
                    <TableRow>
                      <TableCell colSpan={leading}>{t('inventory.revision.total')}</TableCell>
                      <TableCell className="text-right">
                        <span className="font-mono">{formatQty(totals.qty.toFixed())}</span>{' '}
                        <span className="text-[0.8125rem] font-normal text-muted-foreground">
                          {t('inventory.revision.totalBase')}
                        </span>
                      </TableCell>
                      {withPrice ? (
                        <TableCell colSpan={2} className="text-right font-mono">
                          {formatMnt(totals.amount.toFixed())}
                        </TableCell>
                      ) : null}
                      <TableCell />
                    </TableRow>
                    {withPrice && discounted ? (
                      <>
                        <TableRow className="font-normal">
                          <TableCell colSpan={leading + 1} className="text-right">
                            {t('inventory.receipt.form.discountTotal')}
                          </TableCell>
                          <TableCell colSpan={2} className="text-right font-mono">
                            {totals.discount ? formatMnt(totals.discount.toFixed()) : null}
                          </TableCell>
                          <TableCell />
                        </TableRow>
                        <TableRow>
                          <TableCell colSpan={leading + 1} className="text-right">
                            {t('inventory.receipt.form.netTotal')}
                          </TableCell>
                          <TableCell colSpan={2} className="text-right font-mono">
                            {totals.payable ? formatMnt(totals.payable.toFixed()) : null}
                          </TableCell>
                          <TableCell />
                        </TableRow>
                      </>
                    ) : null}
                  </TableFooter>
                )}
              </Table>
            </div>
            {withPrice && totals.discount === null ? (
              <p className="text-sm text-destructive">
                {t('inventory.receipt.discounts.tooLarge')}
              </p>
            ) : null}
            {adding ? (
              <ProductSearch
                autoFocus
                className="max-w-md"
                onPick={(product) => {
                  const unit = {
                    id: product.baseUnit.id,
                    name: product.baseUnit.uomName,
                    factor: '1',
                  };
                  setRows((all) => [
                    ...all,
                    {
                      key: randomUuid(),
                      ref: Math.min(0, ...all.map((row) => row.ref)) - 1,
                      lineId: null,
                      productName: product.name,
                      productSku: product.sku,
                      source: null,
                      units: [unit],
                      unit,
                      qty: '1',
                      typed: null,
                      text: '',
                      free: false,
                      box: null,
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
              <>
                <p className="text-sm text-destructive">{t('inventory.revision.cancelHint')}</p>
                <ReceiptDeletionPreview
                  deletion={deletion}
                  allowed={allowed}
                  onAllow={setAllowed}
                  disabled={pending}
                />
              </>
            ) : null}
            {rows.some(missingPrice) ? (
              <p className="text-sm text-destructive">{t('inventory.revision.priceNeeded')}</p>
            ) : null}
            <FormField
              label={t('inventory.revision.reasonLabel')}
              htmlFor="receipt-revision-reason"
              hint={t('inventory.revision.reasonHint')}
              error={reasonAsked && noReason ? 'validation.required' : undefined}
            >
              <Input
                ref={reasonInput}
                id="receipt-revision-reason"
                value={reason}
                maxLength={500}
                aria-required
                aria-invalid={(reasonAsked && noReason) || undefined}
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

type RowChange = (patch: (row: RevisionRow) => RevisionRow) => void;

/**
 * A line's quantity and unit. Another unit is the same goods counted otherwise (20 boxes become
 * 600 pieces); the line under it says what the stock does and offers the other reading, that only
 * the unit was wrong (3,960 boxes were 3,960 pieces).
 */
function QtyCell({
  row,
  narrow,
  change,
}: {
  row: RevisionRow;
  narrow: boolean;
  change: RowChange;
}) {
  const { t } = useTranslation();
  const unitChange = unitChangeOf(row);
  const base = row.units.find((unit) => new Decimal(unit.factor).eq(1));
  const counted = (qty: string, name: string) => `${formatQty(qty)} ${name}`;
  const offer = !unitChange
    ? null
    : unitChange.sameGoods
      ? new Decimal(unitChange.asNumber).eq(cleanNumber(row.qty))
        ? null
        : { qty: unitChange.asNumber, text: 'inventory.revision.unitAsNumber' as const }
      : unitChange.asGoods === null
        ? null
        : { qty: unitChange.asGoods, text: 'inventory.revision.unitAsGoods' as const };
  return (
    <div className="flex flex-col items-end gap-1">
      <span className="flex items-center justify-end gap-1.5">
        <Input
          aria-label={t('inventory.revision.qtyOf', { product: row.productName })}
          inputMode="decimal"
          className={cn('text-right', narrow ? 'w-18 px-2' : 'w-24')}
          value={row.qty}
          onChange={(event) => {
            const qty = event.target.value;
            change((one) => ({ ...one, qty }));
          }}
        />
        {row.units.length > 1 ? (
          <NativeSelect
            aria-label={t('inventory.revision.unitOf', { product: row.productName })}
            className={narrow ? 'w-24 pl-2' : 'w-26'}
            value={row.unit.id}
            onChange={(event) => {
              const id = Number.parseInt(event.target.value, 10);
              change((one) => withUnit(one, id));
            }}
          >
            {row.units.map((unit) => (
              <option key={unit.id} value={unit.id}>
                {unit.name}
              </option>
            ))}
          </NativeSelect>
        ) : (
          <span className="w-26 text-muted-foreground">{row.unit.name}</span>
        )}
      </span>
      {unitChange && row.source ? (
        <span
          role="status"
          className={cn(
            'max-w-52 text-right text-xs',
            unitChange.sameGoods ? 'text-muted-foreground' : 'text-warning',
          )}
        >
          {unitChange.sameGoods
            ? t('inventory.revision.unitSame', {
                before: counted(row.source.qty, row.source.unit.name),
                after: counted(cleanNumber(row.qty), row.unit.name),
              })
            : t('inventory.revision.unitDiffers', {
                before: counted(unitChange.sourceBase, base?.name ?? ''),
                after: counted(unitChange.base, base?.name ?? ''),
              })}
        </span>
      ) : null}
      {offer ? (
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="h-auto max-w-52 py-1 text-right whitespace-normal"
          onClick={() => change((one) => withQty(one, offer.qty))}
        >
          {t(offer.text, { qty: counted(offer.qty, row.unit.name) })}
        </Button>
      ) : null}
    </div>
  );
}

/**
 * A line's price per unit and its amount (owner 2026-12-28 «тоо ширхэг болон нийт дүнг оруулахад
 * нэгж үнэ шууд бодогддог байх»): whichever is typed, the other follows it.
 */
function MoneyCells({
  row,
  narrow,
  missing,
  change,
}: {
  row: RevisionRow;
  narrow: boolean;
  missing: boolean;
  change: RowChange;
}) {
  const { t } = useTranslation();
  const figures = figuresOf(row);
  if (row.free) {
    return (
      <>
        <TableCell className="pt-4 text-right text-muted-foreground">
          {t('inventory.revision.free')}
        </TableCell>
        <TableCell />
      </>
    );
  }
  return (['price', 'amount'] as const).map((figure) => (
    <TableCell key={figure} className={narrow ? 'px-1.5' : undefined}>
      <MoneyInput
        aria-label={t(
          figure === 'price' ? 'inventory.revision.priceOf' : 'inventory.revision.amountOf',
          { product: row.productName },
        )}
        aria-invalid={missing || (row.typed === figure && !moneyValid(row)) || undefined}
        className={cn(
          'ml-auto',
          narrow ? 'w-24 px-2 @3xl:w-32' : figure === 'price' ? 'w-28' : 'w-32',
        )}
        value={figures[figure]}
        onValueChange={(text) => change((one) => ({ ...one, typed: figure, text }))}
        // An emptied box goes back to what the receipt says.
        onBlur={() => change((one) => (one.text.trim() === '' ? { ...one, typed: null } : one))}
      />
    </TableCell>
  ));
}
