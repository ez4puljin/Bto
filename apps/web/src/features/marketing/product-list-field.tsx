import { Loader2, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { FormField } from '@/components/form';
import { SegmentedControl } from '@/components/list';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ProductSearch } from '../inventory/shared';
import {
  MAX_PICTURE_PRODUCTS,
  type PictureProduct,
  PRICE_MODES,
  type PriceMode,
  priceOf,
} from './picture-products';

/**
 * The products of one picture (owner 2026-12-21): any number up to the limit, the price choice
 * (the supermarket's price with its bulk price, the wholesale price, or typed by hand), and each
 * product's price, filled from the system and editable.
 */
export function ProductListField(props: {
  id: string;
  label: string;
  items: PictureProduct[];
  mode: PriceMode;
  error: string | undefined;
  onMode: (mode: PriceMode) => void;
  onAdd: (id: number, name: string) => void;
  onPrice: (id: number, price: string) => void;
  onRemove: (id: number) => void;
}) {
  const { t } = useTranslation();
  const full = props.items.length >= MAX_PICTURE_PRODUCTS;
  return (
    <FormField
      label={props.label}
      htmlFor={props.id}
      hint={t('marketing.products.hint', { count: MAX_PICTURE_PRODUCTS })}
      error={props.error}
    >
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <span className="text-sm text-muted-foreground">
            {t('marketing.products.priceLabel')}
          </span>
          <SegmentedControl
            options={PRICE_MODES}
            value={props.mode}
            label={(mode) => t(`marketing.products.modes.${mode}`)}
            onChange={props.onMode}
            name={t('marketing.products.priceLabel')}
          />
        </div>
        {props.items.length > 0 ? (
          <ul className="flex flex-col divide-y divide-border rounded-lg border border-border">
            {props.items.map((item) => (
              <li key={item.id} className="flex flex-col gap-1.5 px-3 py-2">
                <div className="flex items-center gap-2">
                  <span className="min-w-0 flex-1 truncate text-sm font-medium">{item.name}</span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={t('marketing.products.remove', { name: item.name })}
                    onClick={() => props.onRemove(item.id)}
                  >
                    <X aria-hidden />
                  </Button>
                </div>
                <div className="flex items-center gap-2">
                  <Input
                    aria-label={t('marketing.products.price', { name: item.name })}
                    value={item.price}
                    maxLength={120}
                    placeholder={
                      props.mode === 'MANUAL'
                        ? t('marketing.products.typePrice')
                        : item.facts
                          ? t('marketing.products.noPrice')
                          : ''
                    }
                    onChange={(event) => props.onPrice(item.id, event.target.value)}
                  />
                  {item.facts === null ? (
                    <Loader2
                      aria-label={t('marketing.filling')}
                      className="size-4 shrink-0 animate-spin text-muted-foreground"
                    />
                  ) : null}
                </div>
                {item.facts && props.mode !== 'MANUAL' && !priceOf(item.facts, props.mode) ? (
                  <p className="text-xs text-muted-foreground">
                    {t(`marketing.products.missing.${props.mode}`)}
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
        ) : null}
        {full ? (
          <p className="text-xs text-muted-foreground">
            {t('marketing.products.full', { count: MAX_PICTURE_PRODUCTS })}
          </p>
        ) : (
          <ProductSearch
            id={props.id}
            className="max-w-none"
            pickLabel={t('marketing.products.add')}
            onPick={(product) => props.onAdd(product.id, product.name)}
          />
        )}
      </div>
    </FormField>
  );
}
