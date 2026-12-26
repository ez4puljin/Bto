import { type FormEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { DialogFormFooter, FormField } from '@/components/form';
import { NativeSelect } from '@/components/native-select';
import { ProblemAlert } from '@/components/problem-alert';
import { Button } from '@/components/ui/button';
import { DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { type ProductSummary, useProduct } from '@/features/catalog/api';
import { ProductSearch } from '@/features/inventory/shared';
import { formatQty } from '@/lib/money';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import { useNoteLabel } from './receiving-notes';
import {
  type StoreReceivingDetail,
  useStoreReceivingBatch,
  useStoreReceivingMutations,
} from './receivings-api';

/**
 * «Бараа нэмэх» (owner 2026-12-13): the floor organizer adds a product that is on the supplier's
 * delivery note but was not scanned (a new product, registered meanwhile) to an OPEN supplier of
 * the day: the product, its unit, the quantity and the note's price. A product already under
 * another supplier of the day is said so, not refused: the same goods can come from two suppliers.
 */
export function AddLineDialog(props: { detail: StoreReceivingDetail; onClose: () => void }) {
  const { t } = useTranslation();
  const [product, setProduct] = useState<ProductSummary | null>(null);
  return (
    <DialogContent size="sm" closeLabel={t('common.close')}>
      <DialogHeader>
        <DialogTitle>
          {t('pos.receivingDays.addTitle', { supplier: props.detail.supplierName })}
        </DialogTitle>
      </DialogHeader>
      <p className="text-sm text-muted-foreground">{t('pos.receivingDays.addHint')}</p>
      {product === null ? (
        <FormField label={t('pos.receivingDays.addProduct')} htmlFor="add-line-product">
          <ProductSearch
            id="add-line-product"
            autoFocus
            className="max-w-none"
            pickLabel={t('pos.receivingDays.addLine')}
            onPick={setProduct}
          />
        </FormField>
      ) : (
        <AddLineForm
          detail={props.detail}
          product={product}
          onOther={() => setProduct(null)}
          onClose={props.onClose}
        />
      )}
    </DialogContent>
  );
}

function AddLineForm(props: {
  detail: StoreReceivingDetail;
  product: ProductSummary;
  onOther: () => void;
  onClose: () => void;
}) {
  const { detail } = props;
  const { t } = useTranslation();
  const mutations = useStoreReceivingMutations();
  const action = useAction();
  const full = useProduct(props.product.id);
  const day = useStoreReceivingBatch(detail.batchId);
  const units = (full.data?.units ?? []).filter((unit) => unit.supersededAt === null);
  const [unitId, setUnitId] = useState<number | null>(null);
  const [qty, setQty] = useState('');
  const [price, setPrice] = useState('');
  const chosen =
    units.find((unit) => unit.id === unitId) ??
    units.find((unit) => unit.isDefaultPurchase) ??
    units.find((unit) => unit.isBase) ??
    units[0];
  const here = detail.lines.find((line) => line.productId === props.product.id);
  const elsewhere = (day.data?.lines ?? []).find(
    (line) => line.productId === props.product.id && line.receivingId !== detail.id,
  );
  const noteLabel = useNoteLabel();
  const elsewhereSupplier = elsewhere
    ? day.data?.suppliers.find((row) => row.receivingId === elsewhere.receivingId)
    : undefined;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!chosen) return;
    void action.run(async () => {
      await mutations.putLine.mutateAsync({
        id: detail.id,
        body: {
          productUnitId: chosen.id,
          qty: qty.trim().replace(',', '.'),
          unitPrice: price.trim().replace(',', '.'),
        },
      });
      toast.success(t('pos.receivingDays.lineAdded', { product: props.product.name }));
      props.onClose();
    });
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <div className="flex items-center gap-2">
        <p className="min-w-0 grow text-sm">
          <span className="font-mono text-muted-foreground">{props.product.sku}</span>{' '}
          {props.product.name}
        </p>
        <Button type="button" variant="outline" onClick={props.onOther}>
          {t('pos.receivingDays.addOtherProduct')}
        </Button>
      </div>
      {here ? (
        <p className="rounded-lg bg-warning-soft px-3 py-2 text-sm text-warning">
          {t('pos.receivingDays.addExists', {
            qty: formatQty(here.enteredQty),
            unit: here.unitName,
          })}
        </p>
      ) : null}
      {elsewhere ? (
        <p className="rounded-lg bg-warning-soft px-3 py-2 text-sm text-warning">
          {t('pos.receivingDays.addElsewhere', {
            supplier:
              elsewhereSupplier && elsewhereSupplier.supplierId !== null
                ? [elsewhereSupplier.supplierName, noteLabel(elsewhereSupplier)]
                    .filter(Boolean)
                    .join(' · ')
                : t('pos.receivingDays.unassigned'),
            qty: formatQty(elsewhere.enteredQty),
            unit: elsewhere.unitName,
          })}
        </p>
      ) : null}
      <ProblemAlert problem={action.problem} />
      <FormField label={t('pos.receivings.fields.unit')} htmlFor="add-line-unit">
        <NativeSelect
          id="add-line-unit"
          value={chosen?.id ?? ''}
          disabled={units.length === 0}
          onChange={(event) => setUnitId(Number.parseInt(event.target.value, 10))}
        >
          {units.map((unit) => (
            <option key={unit.id} value={unit.id}>
              {unit.uomName}
            </option>
          ))}
        </NativeSelect>
      </FormField>
      <FormField label={t('pos.receivings.fields.qty')} htmlFor="add-line-qty">
        <Input
          id="add-line-qty"
          inputMode="decimal"
          autoFocus
          value={qty}
          onChange={(event) => setQty(event.target.value)}
        />
      </FormField>
      <FormField label={t('pos.receivings.fields.unitPrice')} htmlFor="add-line-price">
        <Input
          id="add-line-price"
          inputMode="decimal"
          value={price}
          onChange={(event) => setPrice(event.target.value)}
        />
      </FormField>
      <DialogFormFooter
        pending={mutations.putLine.isPending}
        disabled={!chosen || qty.trim() === '' || price.trim() === ''}
        submitLabel={t('pos.receivingDays.addLine')}
        onCancel={props.onClose}
      />
    </form>
  );
}
