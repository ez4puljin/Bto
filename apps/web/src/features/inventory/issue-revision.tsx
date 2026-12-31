import type { TFunction } from 'i18next';
import { History, Plus, Trash2 } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FormField } from '@/components/form';
import { ProblemAlert } from '@/components/problem-alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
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
import { formatUbDateTime } from '@/lib/dayjs';
import { formatMnt } from '@/lib/money';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import { randomUuid } from '@/lib/uuid';
import type { IssueRevise, IssueRevision } from './api';
import { isQty, useWarehouseOptions } from './helpers';
import { ProductSearch, WarehouseSelect } from './shared';

const PRICE = /^\d{1,12}(\.\d{1,2})?$/;
const ISSUE_WAREHOUSES = ['WHOLESALE', 'STORE'] as const;

/** A line of a posted issue as the edit window holds it (ADR-0335). */
export interface RevisionLine {
  lineId: number | null;
  productUnitId: number;
  productName: string;
  productSku: string;
  unitName: string;
  warehouseId: number;
  qty: string;
  /** A supplier return's price per entered unit; '' none (a new line takes the last receipt). */
  price: string;
}

interface Row extends RevisionLine {
  key: string;
}

/**
 * «Засах» on a posted issue or supplier return (ADR-0335, owner 2026-12-11 «Шууд засдаг байна»):
 * the whole content in one window — quantities, warehouses, prices, lines taken out or added —
 * saved at once; the document keeps its number and the edit goes into its history.
 */
export function RevisionDialog(props: {
  open: boolean;
  onClose: () => void;
  lines: readonly RevisionLine[];
  /** A supplier return: each line's price. */
  withPrice: boolean;
  pending: boolean;
  onSave: (body: IssueRevise) => Promise<unknown>;
}) {
  const { t } = useTranslation();
  const warehouses = useWarehouseOptions(ISSUE_WAREHOUSES).options;
  const action = useAction();
  const [rows, setRows] = useState<Row[]>(() =>
    props.lines.map((line) => ({ ...line, key: randomUuid() })),
  );
  const [reason, setReason] = useState('');
  const [adding, setAdding] = useState(false);
  const change = (key: string, patch: Partial<Row>) =>
    setRows((all) => all.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  const valid =
    rows.length > 0 &&
    rows.every(
      (row) =>
        isQty(row.qty.trim().replace(',', '.')) &&
        (row.price.trim() === '' || PRICE.test(row.price.trim().replace(',', '.'))),
    );
  const save = (event: FormEvent) => {
    event.preventDefault();
    if (!valid) return;
    void action.run(async () => {
      await props.onSave({
        reason: reason.trim() === '' ? null : reason.trim(),
        lines: rows.map((row) => {
          const price = row.price.trim().replace(',', '.');
          return {
            lineId: row.lineId,
            productUnitId: row.productUnitId,
            warehouseId: row.warehouseId,
            enteredQty: row.qty.trim().replace(',', '.'),
            // A new line without a typed price takes the supplier's last receipt price.
            ...(props.withPrice && (price !== '' || row.lineId !== null)
              ? { returnUnitPrice: price === '' ? null : price }
              : {}),
          };
        }),
      });
      toast.success(t('inventory.revision.saved'));
      props.onClose();
    });
  };
  const firstWarehouse = rows[0]?.warehouseId ?? warehouses[0]?.id;

  return (
    <Dialog open={props.open} onOpenChange={(open) => (open ? undefined : props.onClose())}>
      <DialogContent size="xl" closeLabel={t('common.close')}>
        <DialogHeader>
          <DialogTitle>{t('inventory.revision.title')}</DialogTitle>
          <DialogDescription>{t('inventory.revision.hint')}</DialogDescription>
        </DialogHeader>
        <form onSubmit={save} className="flex min-w-0 flex-col gap-4">
          <div className="max-h-[50vh] overflow-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('inventory.product')}</TableHead>
                  <TableHead>{t('inventory.warehouse')}</TableHead>
                  <TableHead className="text-right">{t('inventory.qty')}</TableHead>
                  {props.withPrice ? (
                    <TableHead className="text-right">
                      {t('inventory.supplierReturns.unitPrice')}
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
                    <TableCell>
                      <WarehouseSelect
                        options={warehouses}
                        value={row.warehouseId}
                        emptyLabel={t('inventory.warehouse')}
                        onChange={(id) => (id ? change(row.key, { warehouseId: id }) : undefined)}
                      />
                    </TableCell>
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
                    {props.withPrice ? (
                      <TableCell>
                        <Input
                          aria-label={t('inventory.revision.priceOf', {
                            product: row.productName,
                          })}
                          inputMode="decimal"
                          className="ml-auto w-28 text-right"
                          placeholder={
                            row.lineId === null ? t('inventory.revision.lastPrice') : undefined
                          }
                          value={row.price}
                          onChange={(event) => change(row.key, { price: event.target.value })}
                        />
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
                    warehouseId: firstWarehouse ?? 0,
                    qty: '1',
                    price: '',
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
          {rows.length === 0 ? (
            <p className="text-sm text-destructive">{t('inventory.revision.noLines')}</p>
          ) : null}
          <FormField label={t('inventory.revision.reason')} htmlFor="revision-reason">
            <Input
              id="revision-reason"
              value={reason}
              maxLength={500}
              onChange={(event) => setReason(event.target.value)}
            />
          </FormField>
          <ProblemAlert problem={action.problem} />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={props.onClose}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" disabled={!valid || props.pending} pending={props.pending}>
              {t('inventory.revision.save')}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** «Засварын түүх»: each saved edit of the posted document, who and when, and what changed. */
export function RevisionHistory({ revisions }: { revisions: readonly IssueRevision[] }) {
  const { t } = useTranslation();
  if (revisions.length === 0) return null;
  return (
    <Card role="region" aria-labelledby="revision-history-title">
      <CardHeader>
        <CardTitle id="revision-history-title" className="flex items-center gap-2">
          <History className="size-4" aria-hidden />
          {t('inventory.revision.historyTitle')}
        </CardTitle>
      </CardHeader>
      <CardContent>
        <ol className="flex flex-col gap-3">
          {[...revisions].reverse().map((revision) => (
            <li key={revision.revision} className="flex flex-col gap-1 text-sm">
              <p className="font-medium">
                {t('inventory.revision.historyItem', {
                  n: revision.revision,
                  time: formatUbDateTime(Date.parse(revision.createdAt)),
                  name: revision.createdByName ?? t('common.none'),
                })}
              </p>
              {revision.reason ? (
                <p className="text-muted-foreground">
                  {t('inventory.revision.reasonLine', { reason: revision.reason })}
                </p>
              ) : null}
              <ul className="flex flex-col gap-0.5 pl-4 text-[0.8125rem]">
                {revision.changes.flatMap((change, index) => changeTexts(t, change, index))}
              </ul>
            </li>
          ))}
        </ol>
      </CardContent>
    </Card>
  );
}

function changeTexts(t: TFunction, change: IssueRevision['changes'][number], index: number) {
  const product = `${change.productName} (${change.productSku})`;
  const item = (suffix: string, text: string) => (
    <li key={`${index}-${suffix}`} className="list-disc">
      {text}
    </li>
  );
  if (change.kind === 'NOTE') {
    return [
      item(
        'note',
        t('inventory.revision.changedNote', {
          before: change.noteBefore ?? t('common.none'),
          after: change.noteAfter ?? t('common.none'),
        }),
      ),
    ];
  }
  if (change.kind === 'DOC_DATE') {
    return [
      item(
        'date',
        t('inventory.revision.changedDate', {
          before: change.noteBefore ?? t('common.none'),
          after: change.noteAfter ?? t('common.none'),
        }),
      ),
    ];
  }
  if (change.kind === 'SUPPLIER') {
    return [
      item(
        'supplier',
        t('inventory.revision.changedSupplier', {
          before: change.noteBefore ?? t('common.none'),
          after: change.noteAfter ?? t('common.none'),
        }),
      ),
    ];
  }
  if (change.kind === 'ARRIVED') {
    return [
      item(
        'arrived',
        t('inventory.revision.arrived', {
          product,
          qty: change.qtyAfter ?? '',
          warehouse: change.warehouseName,
        }),
      ),
      ...(change.warehouseNameBefore
        ? [
            item(
              'moved',
              t('inventory.revision.moved', {
                product,
                before: change.warehouseNameBefore,
                after: change.warehouseName,
              }),
            ),
          ]
        : []),
      ...(change.qtyBefore
        ? [
            item(
              'rest',
              t('inventory.revision.arrivedRest', {
                product,
                qty: change.qtyBefore,
                date: change.noteAfter ?? '',
              }),
            ),
          ]
        : []),
    ];
  }
  if (change.kind === 'POSTPONED') {
    return [
      item(
        'postponed',
        t('inventory.revision.postponed', {
          product,
          qty: change.qtyAfter ?? '',
          before: change.noteBefore ?? t('common.none'),
          after: change.noteAfter ?? t('common.none'),
        }),
      ),
    ];
  }
  if (change.kind === 'UNIT') {
    return [
      item(
        'unit',
        t('inventory.revision.changedUnit', {
          product,
          before: change.qtyBefore ?? '',
          after: change.qtyAfter ?? '',
        }),
      ),
    ];
  }
  if (change.kind === 'ADDED') {
    return [
      item(
        'added',
        t('inventory.revision.added', {
          product,
          qty: change.qtyAfter ?? '',
          warehouse: change.warehouseName,
        }),
      ),
    ];
  }
  if (change.kind === 'REMOVED') {
    return [
      item(
        'removed',
        t('inventory.revision.removed', {
          product,
          qty: change.qtyBefore ?? '',
          warehouse: change.warehouseName,
        }),
      ),
    ];
  }
  const texts = [];
  if (change.qtyBefore !== change.qtyAfter) {
    texts.push(
      item(
        'qty',
        t('inventory.revision.changedQty', {
          product,
          before: change.qtyBefore ?? '',
          after: change.qtyAfter ?? '',
        }),
      ),
    );
  }
  if (change.warehouseNameBefore) {
    texts.push(
      item(
        'moved',
        t('inventory.revision.moved', {
          product,
          before: change.warehouseNameBefore,
          after: change.warehouseName,
        }),
      ),
    );
  }
  if (change.priceBefore !== change.priceAfter) {
    texts.push(
      item(
        'price',
        t('inventory.revision.changedPrice', {
          product,
          before: change.priceBefore === null ? t('common.none') : formatMnt(change.priceBefore),
          after: change.priceAfter === null ? t('common.none') : formatMnt(change.priceAfter),
        }),
      ),
    );
  }
  // The amount typed instead of the price (ADR-0419): kept to the tugrik.
  if (change.amountAfter != null && change.amountBefore !== change.amountAfter) {
    texts.push(
      item(
        'amount',
        t('inventory.revision.changedAmount', {
          product,
          before: change.amountBefore == null ? t('common.none') : formatMnt(change.amountBefore),
          after: formatMnt(change.amountAfter),
        }),
      ),
    );
  }
  return texts;
}
