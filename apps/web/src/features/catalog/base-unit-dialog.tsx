import { TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useHasPermission } from '@/app/auth-context';
import { FormField } from '@/components/form';
import { NativeSelect } from '@/components/native-select';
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
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import {
  type ProductDetail,
  type ProductUnit,
  useBaseUnitUse,
  useCatalogMutations,
  useUoms,
} from './api';

/**
 * «Суурь нэгж солих» (ADR-0319): the base unit takes another unit of measure when the wrong one
 * was chosen. Nothing is converted, which the dialog says in numbers; a product that documents
 * already name is changed only by the holder of the base unit right, and is told so before saving.
 */
export function BaseUnitDialog(props: {
  product: ProductDetail;
  base: ProductUnit;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { product, base } = props;
  const uoms = useUoms();
  const use = useBaseUnitUse(product.id);
  const mayWhenUsed = useHasPermission('catalog.products.base_unit');
  const mutations = useCatalogMutations();
  const action = useAction();
  const [chosen, setChosen] = useState('');
  const taken = new Set(
    product.units.filter((unit) => unit.supersededAt === null).map((unit) => unit.uomId),
  );
  const inUse = use.data?.inUse ?? false;
  // Quantities already written may have decimals: a unit counted whole cannot take them.
  const options = (uoms.data ?? []).filter(
    (uom) =>
      uom.code !== 'BOX' && !taken.has(uom.id) && !(inUse && base.fractional && !uom.fractional),
  );
  const target = options.find((uom) => String(uom.id) === chosen) ?? null;
  const blocked = inUse && !mayWhenUsed;

  const save = async () => {
    if (!target) return;
    const ok = await action.run(() =>
      mutations.changeBaseUnit.mutateAsync({ id: product.id, uomId: target.id }),
    );
    if (!ok) return;
    toast.success(t('catalog.units.baseChange.saved', { unit: target.name }));
    props.onClose();
  };

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : props.onClose())}>
      <DialogContent closeLabel={t('common.close')}>
        <DialogHeader>
          <DialogTitle>{t('catalog.units.baseChange.title')}</DialogTitle>
          <DialogDescription>
            {t('catalog.units.baseChange.current', { unit: base.uomName })}
          </DialogDescription>
        </DialogHeader>
        <ProblemAlert problem={action.problem} />
        {use.isPending ? (
          <p className="text-sm text-muted-foreground">{t('common.loading')}</p>
        ) : blocked ? (
          <p className="text-sm">{t('catalog.units.baseChange.adminOnly')}</p>
        ) : (
          <div className="flex flex-col gap-4">
            <FormField label={t('catalog.units.baseChange.newUnit')} htmlFor="base-unit-new">
              <NativeSelect
                id="base-unit-new"
                value={chosen}
                onChange={(event) => setChosen(event.target.value)}
              >
                <option value="">{t('catalog.units.baseChange.choose')}</option>
                {options.map((uom) => (
                  <option key={uom.id} value={String(uom.id)}>
                    {uom.name}
                  </option>
                ))}
              </NativeSelect>
            </FormField>
            {inUse ? (
              <p className="flex gap-2.5 rounded-xl bg-warning-soft px-3.5 py-3 text-sm">
                <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-warning" />
                <span>
                  {t('catalog.units.baseChange.usedHint', {
                    from: base.uomName,
                    to: target?.name ?? t('catalog.units.baseChange.newUnitWord'),
                  })}
                </span>
              </p>
            ) : (
              <p className="text-sm text-muted-foreground">
                {t('catalog.units.baseChange.freeHint')}
              </p>
            )}
            <p className="text-sm text-muted-foreground">
              {t('catalog.units.baseChange.afterHint')}
            </p>
          </div>
        )}
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={props.onClose}>
            {t(blocked ? 'common.close' : 'common.cancel')}
          </Button>
          {blocked || use.isPending ? null : (
            <Button
              type="button"
              disabled={!target || mutations.changeBaseUnit.isPending}
              onClick={() => void save()}
            >
              {t('catalog.units.baseChange.confirm')}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
