import { zodResolver } from '@hookform/resolvers/zod';
import type { ProblemDetails } from '@tugeel/api-client';
import { useMemo, useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { FormField, FormFooter, FormSection } from '@/components/form';
import { NativeSelect } from '@/components/native-select';
import { ProblemAlert } from '@/components/problem-alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { problemFromError } from '@/lib/problem';
import { type Category, useFreightClasses } from './api';
import { categoryTree } from './category-tree';
import { type ProductFormValues, productSchema } from './product-schema';

/** A duplicate SKU is shown on the SKU field rather than as a page error. */
function isSkuTaken(problem: ProblemDetails): boolean {
  return problem.code === 'DUPLICATE_VALUE' && problem.params?.constraint === 'products_sku_key';
}

/**
 * The product card's form: code, name, category, weight, freight class and status. Units, barcodes, photos and
 * the e-Barimt data have their own cards; a new product is registered on its own page (ADR-0044).
 */
export function ProductForm(props: {
  defaultValues: ProductFormValues;
  categories: readonly Category[];
  readOnly?: boolean;
  submitLabel: string;
  /** Resolves to the API problem, or null when saved. */
  onSubmit: (values: ProductFormValues) => Promise<ProblemDetails | null>;
  /** Editing in a card: «Болих» returns to reading (ADR-0042). */
  onCancel?: () => void;
  /**
   * The code the product takes in another category (owner 2026-12-10): asked when the category
   * changes, and written into the code field, where it may still be typed over.
   */
  suggestSku?: (categoryId: number) => Promise<string>;
}) {
  const { t } = useTranslation();
  const form = useForm<ProductFormValues>({
    resolver: zodResolver(productSchema),
    defaultValues: props.defaultValues,
  });
  const [problem, setProblem] = useState<ProblemDetails | null>(null);
  const tree = useMemo(() => categoryTree(props.categories), [props.categories]);
  const freightClasses = useFreightClasses();
  const { errors, isSubmitting } = form.formState;
  const [skuFilled, setSkuFilled] = useState(false);
  const categoryField = form.register('categoryId');
  const { suggestSku, defaultValues } = props;

  // Another category has its own block of codes: its next code replaces the product's, and going
  // back to the category it had brings its code back.
  const followCategory = async (chosen: string) => {
    if (!suggestSku || !chosen) return;
    if (chosen === defaultValues.categoryId) {
      form.setValue('sku', defaultValues.sku, { shouldValidate: true });
      setSkuFilled(false);
      return;
    }
    try {
      const sku = await suggestSku(Number.parseInt(chosen, 10));
      if (form.getValues('categoryId') !== chosen) return;
      form.setValue('sku', sku, { shouldValidate: true, shouldDirty: true });
      setSkuFilled(sku !== defaultValues.sku);
      setProblem(null);
    } catch (error) {
      if (form.getValues('categoryId') === chosen) setProblem(problemFromError(error));
    }
  };

  const submit = form.handleSubmit(async (values) => {
    const result = await props.onSubmit(values);
    if (result && isSkuTaken(result)) {
      setProblem(null);
      form.setError(
        'sku',
        { type: 'server', message: 'validation.skuTaken' },
        { shouldFocus: true },
      );
      return;
    }
    setProblem(result);
  });

  return (
    <form className="flex flex-col gap-5" noValidate onSubmit={(event) => void submit(event)}>
      <ProblemAlert problem={problem} />
      <fieldset disabled={props.readOnly} className="flex min-w-0 flex-col gap-5">
        <FormSection title={t('catalog.product.sectionGeneral')} plain>
          <div className="grid gap-4 md:grid-cols-[11rem_minmax(0,1fr)]">
            <FormField
              label={t('catalog.product.sku')}
              htmlFor="product-sku"
              error={errors.sku?.message}
              hint={skuFilled ? t('catalog.product.skuFilled') : undefined}
            >
              <Input
                id="product-sku"
                inputMode="numeric"
                autoComplete="off"
                className="font-mono"
                {...form.register('sku')}
              />
            </FormField>
            <FormField
              label={t('catalog.product.name')}
              htmlFor="product-name"
              error={errors.name?.message}
            >
              <Input id="product-name" autoComplete="off" {...form.register('name')} />
            </FormField>
          </div>
          <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_11rem_11rem] md:items-end">
            <FormField
              label={t('catalog.product.category')}
              htmlFor="product-category"
              error={errors.categoryId?.message}
            >
              <NativeSelect
                id="product-category"
                {...categoryField}
                onChange={(event) => {
                  void categoryField.onChange(event);
                  void followCategory(event.target.value);
                }}
              >
                <option value="">{t('catalog.product.chooseCategory')}</option>
                {tree.map((node) => (
                  <option
                    key={node.category.id}
                    value={String(node.category.id)}
                    disabled={node.category.childCount > 0}
                  >
                    {node.path}
                  </option>
                ))}
              </NativeSelect>
            </FormField>
            <FormField
              label={t('catalog.product.weight')}
              htmlFor="product-weight"
              error={errors.weightKg?.message}
            >
              <Input
                id="product-weight"
                inputMode="decimal"
                autoComplete="off"
                className="font-mono"
                {...form.register('weightKg')}
              />
            </FormField>
            <FormField
              label={t('catalog.product.key.freightClass')}
              htmlFor="product-freight-class"
            >
              <NativeSelect id="product-freight-class" {...form.register('freightClassId')}>
                <option value="">{t('catalog.products.bulk.chooseFreightClass')}</option>
                {(freightClasses.data?.data ?? []).map((row) => (
                  <option key={row.id} value={String(row.id)}>
                    {row.name}
                  </option>
                ))}
              </NativeSelect>
            </FormField>
            <FormField label={t('catalog.product.status')} htmlFor="product-status">
              <Controller
                control={form.control}
                name="status"
                render={({ field }) => (
                  <div className="flex h-10 items-center gap-2.5">
                    <Switch
                      id="product-status"
                      checked={field.value === 'ACTIVE'}
                      onCheckedChange={(checked) => field.onChange(checked ? 'ACTIVE' : 'INACTIVE')}
                    />
                    <span className="text-sm">{t(`catalog.products.status.${field.value}`)}</span>
                  </div>
                )}
              />
            </FormField>
          </div>
        </FormSection>
      </fieldset>
      {props.readOnly ? null : (
        <FormFooter>
          {props.onCancel ? (
            <Button type="button" variant="ghost" onClick={props.onCancel}>
              {t('common.cancel')}
            </Button>
          ) : null}
          <Button type="submit" disabled={isSubmitting}>
            {props.submitLabel}
          </Button>
        </FormFooter>
      )}
    </form>
  );
}
